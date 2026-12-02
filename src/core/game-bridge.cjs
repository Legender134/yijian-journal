'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { realDirectory, sha, isWithin } = require('./saves.cjs');
const { readStable, writeBytes, safeId, SLOT } = require('./timeline.cjs');
const provenance = require('../game-bridge/provenance.json');
const { PROTOCOL, assertNativePath, grantFrame, commandFrame } = require('./native-io.cjs');
const { readDialogue, isKnownChoiceStep } = require('./live-guidance.cjs');
const { atomicWrite } = require('./store.cjs');
const { NpcObservationReader } = require('./live-npc-state.cjs');
const resources = path.join(__dirname, '..', 'game-bridge');
const NATIVE_MOD = 'YijianJournalUnicode';
const slash = (p) => p.replaceAll('\\', '/');
const same = (a, b) => slash(a).toLowerCase() === slash(b).toLowerCase();
const json = (file) => JSON.parse(readStable(file).toString('utf8'));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function bridgeStateRoot(game, userData, test = false) {
  const root = path.join(userData, 'game-bridge');
  if (test || !game?.installed) return root;
  try {
    const bin = path.join(game.path, 'Wandering_Sword', 'Binaries', 'Win64');
    const legacy = path.join(bin, 'ue4ss', 'YijianJournal');
    const marker = json(path.join(bin, '.yijian-component.json'));
    // Keep the runtime directory used by existing components and their token.
    if (
      marker.schema === 1 &&
      ['YijianJournalBridge', 'YijianSaveProbe'].includes(marker.mod) &&
      same(marker.root, legacy)
    )
      return legacy;
  } catch {}
  return root;
}
function activeSteamId() {
  const out = execFileSync(
    'reg.exe',
    ['query', 'HKCU\\Software\\Valve\\Steam\\ActiveProcess', '/v', 'ActiveUser'],
    { encoding: 'utf8', windowsHide: true, timeout: 3000 },
  );
  const match = out.match(/ActiveUser\s+REG_DWORD\s+(0x[a-f0-9]+)/i);
  if (!match || BigInt(match[1]) === 0n) throw Error('无法确认当前 Steam 账户，请先登录 Steam');
  return String(76561197960265728n + BigInt(match[1]));
}
class GameBridge {
  constructor(
    root,
    timeline,
    {
      getGame,
      stopped,
      blocked = () => false,
      notify = () => {},
      account = activeSteamId,
      now = Date.now,
      test = false,
      guidanceFile,
    } = {},
  ) {
    fs.mkdirSync(root, { recursive: true });
    this.root = realDirectory(root);
    fs.mkdirSync(path.join(this.root, 'receipts'), { recursive: true });
    realDirectory(path.join(this.root, 'receipts'));
    this.timeline = timeline;
    this.getGame = getGame;
    this.stopped = stopped;
    this.blocked = blocked;
    this.notify = notify;
    this.account = account;
    this.now = now;
    this.test = test;
    this.busy = false;
    this.loadQueued = false;
    this.error = '';
    this.nextSaveAt = 0;
    this.hashCache = new Map();
    this.disposed = false;
    this.quiescing = false;
    this.grantBinding = '';
    this.guidanceSource = '';
    this.guidanceFile = guidanceFile;
    if (timeline.data.enabled && timeline.data.nativeProtocol !== PROTOCOL) {
      timeline.stop();
      this.error = '接入协议已升级，请保护存档并重新明确开启时间线；原历史副本已保留';
    }
    const script = fs.readFileSync(path.join(resources, 'main.lua'));
    this.revision = sha(script);
    this.script = Buffer.from(
      script
        .toString('utf8')
        .replace('__JOURNAL_ROOT__', JSON.stringify(slash(this.root) + '/'))
        .replace('__JOURNAL_REVISION__', JSON.stringify(this.revision)),
    );
    this.scriptHash = sha(this.script);
    const keyFile = path.join(this.root, 'token.txt');
    if (fs.existsSync(keyFile)) this.token = readStable(keyFile).toString('utf8');
    else {
      this.token = crypto.randomBytes(32).toString('hex');
      writeBytes(keyFile, Buffer.from(this.token));
    }
    if (!/^[a-f0-9]{64}$/.test(this.token)) throw Error('游戏接入密钥损坏，原文件已保留');
    this.npcReader = new NpcObservationReader({
      read: () => readStable(path.join(this.root, 'npc-observation.json')),
      token: this.token,
      revision: this.revision,
      now: this.now,
    });
    if (timeline.data.source && !test) {
      try {
        this.connect(timeline.data.source);
      } catch (e) {
        // Passive save reading can use legacy or manually selected directories.
        // Their native compatibility is checked when automatic saving is enabled.
        if (timeline.data.enabled || timeline.data.pending) {
          this.error = e.message;
          try {
            timeline.stop();
          } catch {}
        }
      }
    }
  }
  checkedHash(file) {
    const s = fs.lstatSync(file, { bigint: true });
    if (!s.isFile() || s.isSymbolicLink()) throw Error('游戏接入文件异常');
    const stamp = [s.size, s.mtimeNs, s.ctimeNs, s.ino].join(':');
    const cached = this.hashCache.get(file);
    if (cached?.stamp === stamp) return cached.hash;
    // Native executables exceed the save-file limit; they are read only here.
    const hash = sha(fs.readFileSync(file)),
      after = fs.lstatSync(file, { bigint: true });
    if (stamp !== [after.size, after.mtimeNs, after.ctimeNs, after.ino].join(':'))
      throw Error('游戏接入文件正在变化');
    this.hashCache.set(file, { stamp, hash });
    return hash;
  }
  nativePathIssue(source = this.timeline.data.source) {
    try {
      assertNativePath(this.root, '手札数据目录');
      assertNativePath(source, '存档目录');
      return '';
    } catch (e) {
      return e.message;
    }
  }
  location(source = this.timeline.data.source, options) {
    if (this.test) throw Error('测试环境不接入实际游戏');
    const pathIssue = this.nativePathIssue(source);
    if (pathIssue) throw Error(pathIssue);
    const game = this.getGame(options);
    if (!game?.installed || game.build !== provenance.gameBuild)
      throw Error('原生存读档只支持已验证的游戏 Build ' + provenance.gameBuild + '；更新后请先停用接入组件');
    const bin = realDirectory(path.join(game.path, 'Wandering_Sword', 'Binaries', 'Win64'));
    if (this.checkedHash(path.join(bin, 'JH-Win64-Shipping.exe')) !== provenance.gameExeSha256)
      throw Error('游戏程序与已验证版本不一致，已停止接入');
    return bin;
  }
  heartbeat() {
    try {
      const s = json(path.join(this.root, 'state.json')),
        age = this.now() / 1000 - s.at;
      if (
        s.protocol !== PROTOCOL ||
        !Number.isSafeInteger(s.at) ||
        age < -2 ||
        age > 3 ||
        typeof s.ready !== 'boolean' ||
        !/^\d+-\d+$/.test(s.session)
      )
        return null;
      return s;
    } catch {
      return null;
    }
  }
  connected(s = this.heartbeat()) {
    return (
      !!s &&
      s.token === this.token &&
      s.revision === this.revision &&
      typeof s.source === 'string' &&
      same(s.source, this.guidanceSource || (this.test ? this.timeline.data.source : ''))
    );
  }
  guidanceAccountIssue(source) {
    if (!this.statusAccount || this.now() - this.statusAccount.at >= 5000) {
      try {
        this.statusAccount = { at: this.now(), account: this.account() };
      } catch (e) {
        this.statusAccount = { at: this.now(), error: e.message };
      }
    }
    return (
      this.statusAccount.error ||
      (path.basename(path.dirname(source || '')) !== this.statusAccount.account
        ? '存档目录与当前 Steam 账户不一致，已停止游戏接入'
        : '')
    );
  }
  restoreDialogueContext(session, source) {
    const fresh = {
      session,
      source,
      lastQuestId: 0,
      suppressed: new Set(),
      observationEpoch: 0,
      liveSuppressed: new Set(),
    };
    if (!this.guidanceFile) return fresh;
    for (const file of [this.guidanceFile, this.guidanceFile + '.previous']) {
      try {
        if (fs.lstatSync(file).size > 65536) throw Error('Invalid guidance record');
        const saved = json(file);
        if (
          saved?.schema !== 1 ||
          typeof saved.source !== 'string' ||
          saved.source.length > 4096 ||
          !/^\d+-\d+$/.test(saved.session) ||
          !/^[a-f0-9]{64}$/.test(saved.revision) ||
          !/^[a-f0-9]{64}$/.test(saved.tokenHash) ||
          !(saved.lastQuestId === 0 || isKnownChoiceStep(saved.lastQuestId)) ||
          !Array.isArray(saved.suppressed) ||
          saved.suppressed.length > 256 ||
          saved.suppressed.some((id) => !isKnownChoiceStep(id)) ||
          (saved.observationEpoch !== undefined &&
            (!Number.isSafeInteger(saved.observationEpoch) || saved.observationEpoch < 0)) ||
          (saved.liveSuppressed !== undefined &&
            (!Array.isArray(saved.liveSuppressed) ||
              saved.liveSuppressed.length > 256 ||
              saved.liveSuppressed.some((id) => !saved.suppressed.includes(id))))
        )
          throw Error('Invalid guidance record');
        // A valid record for a different game session/source must never fall
        // back to an older, coincidentally matching previous copy.
        if (
          saved.session === session &&
          same(saved.source, source) &&
          saved.revision === this.revision &&
          saved.tokenHash === sha(Buffer.from(this.token))
        ) {
          fresh.lastQuestId = saved.lastQuestId;
          fresh.suppressed = new Set(saved.suppressed);
          fresh.observationEpoch = saved.observationEpoch || 0;
          fresh.liveSuppressed = new Set(saved.liveSuppressed || saved.suppressed);
        }
        break;
      } catch {
        if (file === this.guidanceFile && fs.existsSync(file)) this.guidanceRecovering = true;
      }
    }
    return fresh;
  }
  persistDialogueContext() {
    if (!this.guidanceFile || !this.dialogueContext) return;
    const current = this.dialogueContext;
    const saved = {
      schema: 1,
      session: current.session,
      source: current.source,
      revision: this.revision,
      tokenHash: sha(Buffer.from(this.token)),
      lastQuestId: isKnownChoiceStep(current.lastQuestId) ? current.lastQuestId : 0,
      suppressed: [...current.suppressed],
      observationEpoch: current.observationEpoch,
      liveSuppressed: [...current.liveSuppressed],
    };
    const signature = JSON.stringify(saved);
    if (signature === this.guidanceStoredSignature) return;
    try {
      atomicWrite(this.guidanceFile, saved, !!this.guidanceRecovering);
      this.guidanceRecovering = false;
      this.guidanceStoredSignature = signature;
    } catch {
      this.error = '现场提醒记录未能保存，重启手札后可能重复提示；请检查手札数据目录是否可写。';
    }
  }
  liveGuidance(source) {
    const priorObservation = () => {
      const last = this.npcReader.last;
      return last && typeof last.source === 'string' && same(source, last.source)
        ? { lastLiveAt: last.at * 1000 }
        : {};
    };
    const withdraw = () => {
      this.npcReader.withdraw();
      const current = this.dialogueContext;
      if (
        !current ||
        typeof source !== 'string' ||
        !same(source, current.source) ||
        !same(source, this.guidanceSource || (this.test ? this.timeline.data.source : ''))
      )
        return null;
      if (isKnownChoiceStep(current.lastQuestId)) {
        current.suppressed.add(current.lastQuestId);
        current.liveSuppressed.add(current.lastQuestId);
      }
      current.lastQuestId = 0;
      this.persistDialogueContext();
      return { dialogue: null, suppressedQuestIds: [...current.suppressed], ...priorObservation() };
    };
    if (
      this.disposed ||
      this.busy ||
      this.loadQueued ||
      this.quiescing ||
      this.timeline.data.pending ||
      this.blocked() ||
      (!this.test && (!this.installation().installed || this.guidanceAccountIssue(source)))
    ) {
      return withdraw();
    }
    const state = this.heartbeat();
    if (
      !this.connected(state) ||
      typeof source !== 'string' ||
      !same(source, state.source) ||
      (!state.ready && state.reason !== '菜单或对话中暂停保存')
    ) {
      return withdraw();
    }
    if (this.dialogueContext?.session !== state.session || !same(this.dialogueContext.source, source)) {
      this.dialogueContext = this.restoreDialogueContext(state.session, source);
    }
    const current = this.dialogueContext;
    const dialogue = readDialogue(state.dialogue);
    if (dialogue) {
      if (isKnownChoiceStep(current.lastQuestId) && current.lastQuestId !== dialogue.questId) {
        current.suppressed.add(current.lastQuestId);
        current.liveSuppressed.add(current.lastQuestId);
      }
      current.lastQuestId = dialogue.questId;
      current.suppressed.delete(dialogue.questId);
      current.liveSuppressed.delete(dialogue.questId);
    } else if (current.lastQuestId) {
      if (isKnownChoiceStep(current.lastQuestId)) {
        current.suppressed.add(current.lastQuestId);
        current.liveSuppressed.add(current.lastQuestId);
      }
      current.lastQuestId = 0;
    }
    const npcState = this.npcReader.sample(state);
    // A verified full observation after loading/travel replaces the previous
    // world's choice retirement. Keep saved-reference retirement separately:
    // a later disconnect must not revive advice from an older saved file.
    if (npcState && npcState.epoch > current.observationEpoch) {
      current.observationEpoch = npcState.epoch;
      current.liveSuppressed.clear();
    }
    this.persistDialogueContext();
    return {
      dialogue,
      suppressedQuestIds: [...(npcState ? current.liveSuppressed : current.suppressed)],
      ...(!npcState ? priorObservation() : {}),
      ...(npcState ? { npcState } : {}),
    };
  }
  hintQuiet() {
    if (this.busy || this.loadQueued || this.timeline.data.pending || this.quiescing) return true;
    const state = this.heartbeat();
    if (!this.connected(state)) return false;
    if (this.disposed || this.blocked()) return true;
    // Dialogue pauses native saving, but saved-progress advice is useful at
    // precisely this moment. Command readiness remains guarded by assertReady.
    if (!state.ready && state.reason !== '菜单或对话中暂停保存') return true;
    const now = performance.now();
    if (!this.hintAvailability || now - this.hintAvailability.at >= 5000) this.summary();
    return !this.hintAvailability.available;
  }
  canStop() {
    return !this.busy && !this.heartbeat() && this.stopped();
  }
  installation(options) {
    try {
      const bin = this.location(undefined, options),
        marker = path.join(bin, '.yijian-component.json');
      if (!fs.existsSync(marker)) return { installed: false, reason: '尚未安装游戏接入组件' };
      const m = json(marker);
      if (
        m.schema !== 1 ||
        !['YijianJournalBridge', 'YijianSaveProbe'].includes(m.mod) ||
        !same(m.root, this.root)
      )
        throw Error('已有组件属于其他数据目录，请使用原来的手札');
      if (m.protocol !== PROTOCOL || m.nativeMod !== NATIVE_MOD)
        throw Error('接入协议需要更新，请退出游戏后更新组件并重新开启时间线');
      const native = provenance.nativeIO;
      if (
        native?.protocol !== PROTOCOL ||
        !/^[a-f0-9]{64}$/.test(native.sha256) ||
        native.mod !== NATIVE_MOD ||
        this.checkedHash(path.join(bin, 'ue4ss', 'Mods', NATIVE_MOD, 'dlls', 'main.dll')) !== native.sha256
      )
        throw Error('Unicode 接入组件校验失败，请退出游戏后更新组件');
      for (const [name, hash] of Object.entries(provenance.files))
        if (this.checkedHash(path.join(bin, name)) !== hash) throw Error('游戏接入组件校验失败');
      const mods = path.join(bin, 'ue4ss', 'Mods');
      const script = path.join(mods, m.mod, 'Scripts', 'main.lua');
      if (!fs.existsSync(script) || this.checkedHash(script) !== this.scriptHash)
        throw Error('游戏接入脚本需要更新，请退出游戏后更新组件');
      const control = path.join(mods, 'yijian-mods.txt');
      try {
        if (readStable(control).toString('utf8').trim() !== NATIVE_MOD + ' : 1\n' + m.mod + ' : 1')
          throw Error();
        const settings = readStable(path.join(bin, 'ue4ss', 'UE4SS-settings.ini')).toString('utf8');
        const paths = [...settings.matchAll(/^ControllingModsTxt\s*=\s*([^\r\n]*)$/gm)];
        if (paths.length !== 1 || paths[0][1].trim() !== 'Mods/yijian-mods.txt') throw Error();
      } catch {
        throw Error('游戏接入配置需要更新，请退出游戏后更新组件');
      }
      return { installed: true, mod: m.mod, bin };
    } catch (e) {
      return { installed: false, reason: e.message };
    }
  }
  assertLaunchSafe() {
    if (this.test) throw Error('测试环境不接入实际游戏');
    const game = this.getGame({ force: true });
    if (!game?.installed) return;
    const bin = path.join(game.path, 'Wandering_Sword', 'Binaries', 'Win64');
    const proxy = path.join(bin, 'dwmapi.dll');
    if (!fs.existsSync(proxy)) return;
    let marker;
    try {
      marker = json(path.join(bin, '.yijian-component.json'));
    } catch {
      return;
    }
    // Ordinary launches do not require native setup. Only a recognized active
    // project proxy needs the game's pinned compatibility check before Steam.
    if (marker?.schema !== 1 || !['YijianJournalBridge', 'YijianSaveProbe'].includes(marker.mod)) return;
    if (this.checkedHash(proxy) !== provenance.files['dwmapi.dll'])
      throw Error('游戏接入加载文件已变化，请先核对接入组件，再开始游戏');
    if (
      game.build !== provenance.gameBuild ||
      this.checkedHash(path.join(bin, 'JH-Win64-Shipping.exe')) !== provenance.gameExeSha256
    )
      throw Error(
        '游戏版本与接入组件不兼容，请先在原手札的存档匣中停用接入，再开始游戏；查询和完整备份仍可使用',
      );
  }
  install() {
    if (this.busy || this.loadQueued || !this.canStop()) throw Error('请先退出游戏，再安装或更新接入组件');
    const native = provenance.nativeIO;
    if (native?.protocol !== PROTOCOL || native.mod !== NATIVE_MOD || !/^[a-f0-9]{64}$/.test(native.sha256))
      throw Error('Unicode 原生组件缺少已固定的构建来源，已停止安装');
    const nativeBytes = fs.readFileSync(path.join(resources, 'runtime', 'unicode', 'main.dll'));
    if (sha(nativeBytes) !== native.sha256) throw Error('Unicode 内置组件校验失败，已停止安装');
    const bin = this.location(undefined, { force: true }),
      marker = path.join(bin, '.yijian-component.json');
    let mod = 'YijianJournalBridge',
      existing,
      markerBytes;
    if (fs.existsSync(marker)) {
      markerBytes = readStable(marker);
      existing = JSON.parse(markerBytes.toString('utf8'));
      if (
        existing.schema !== 1 ||
        !same(existing.root, this.root) ||
        !['YijianJournalBridge', 'YijianSaveProbe'].includes(existing.mod)
      )
        throw Error('已有组件不属于当前手札');
      mod = existing.mod;
    } else if (
      fs.existsSync(path.join(bin, 'dwmapi.dll')) ||
      (fs.existsSync(path.join(bin, 'ue4ss')) &&
        fs.readdirSync(realDirectory(path.join(bin, 'ue4ss'))).some((name) => name !== 'YijianJournal'))
    )
      throw Error('已有其他游戏接入文件，已保留原组件；不能自动覆盖');
    const nativeTarget = path.join(bin, 'ue4ss', 'Mods', NATIVE_MOD, 'dlls', 'main.dll');
    let previousNative;
    if (fs.existsSync(nativeTarget) && this.checkedHash(nativeTarget) !== native.sha256) {
      if (
        existing?.protocol !== PROTOCOL ||
        existing.nativeMod !== NATIVE_MOD ||
        !/^[a-f0-9]{64}$/.test(existing.unicodeSha256) ||
        !native.upgradeFromSha256?.includes(existing.unicodeSha256)
      )
        throw Error('已有 Unicode 接入文件不匹配，已保留原组件');
      for (const relative of [
        'ue4ss',
        'ue4ss/Mods',
        'ue4ss/Mods/' + NATIVE_MOD,
        'ue4ss/Mods/' + NATIVE_MOD + '/dlls',
      ])
        realDirectory(path.join(bin, relative));
      previousNative = readStable(nativeTarget);
      if (sha(previousNative) !== existing.unicodeSha256)
        throw Error('已有 Unicode 接入文件与安装记录不符，已保留原组件');
    }
    // Verify every existing runtime pin before creating a protection copy or changing the game.
    const runtimeFiles = [];
    for (const [name, hash] of Object.entries(provenance.files)) {
      const bytes = fs.readFileSync(path.join(resources, 'runtime', name));
      if (sha(bytes) !== hash) throw Error('内置组件校验失败');
      const target = path.join(bin, name);
      if (fs.existsSync(target) && this.checkedHash(target) !== hash)
        throw Error('已有组件发生了变化，已停止安装');
      runtimeFiles.push({ target, bytes, hash });
    }
    if (previousNative) {
      // The runtime may be legacy game-local state; component protection always lives in app data.
      let dataRoot;
      try {
        dataRoot = realDirectory(path.dirname(this.timeline.root));
      } catch (e) {
        throw Error('无法确认手札数据目录，原组件已保留；请检查数据目录后重试', { cause: e });
      }
      const gameRoot = realDirectory(path.resolve(bin, '..', '..', '..'));
      if (isWithin(dataRoot, gameRoot) || isWithin(gameRoot, dataRoot))
        throw Error('组件保护目录不能与游戏安装目录重叠，已保留原组件');
      const backupsRoot = path.join(dataRoot, 'component-backups');
      const backups = path.join(backupsRoot, NATIVE_MOD);
      const backup = path.join(backups, existing.unicodeSha256 + '.dll');
      let protectedBytes;
      try {
        fs.mkdirSync(backupsRoot, { recursive: true });
        realDirectory(backupsRoot);
        fs.mkdirSync(backups, { recursive: true });
        realDirectory(backups);
        if (!fs.existsSync(backup)) {
          const staged = path.join(backups, '.' + crypto.randomUUID() + '.tmp');
          writeBytes(staged, previousNative);
          try {
            // Publish complete, flushed bytes atomically without replacing a racing protection copy.
            fs.linkSync(staged, backup);
          } catch (e) {
            if (e.code !== 'EEXIST') throw e;
          } finally {
            fs.unlinkSync(staged);
          }
        }
        protectedBytes = readStable(backup);
      } catch (e) {
        throw Error('无法保护旧接入组件，原组件已保留；请检查手札数据目录权限后重试', { cause: e });
      }
      if (sha(protectedBytes) !== existing.unicodeSha256)
        throw Error('已有组件保护副本不匹配，已保留原组件和副本');
      if (this.busy || this.loadQueued || !this.canStop()) throw Error('请先退出游戏，再安装或更新接入组件');
      if (!readStable(marker).equals(markerBytes) || !readStable(nativeTarget).equals(previousNative))
        throw Error('已有接入组件正在变化，已保留原组件');
      writeBytes(nativeTarget, nativeBytes);
    }
    for (const { target, bytes, hash } of runtimeFiles) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      realDirectory(path.dirname(target));
      if (!fs.existsSync(target)) writeBytes(target, bytes);
      else if (this.checkedHash(target) !== hash) throw Error('已有组件发生了变化，已停止安装');
    }
    const ue = realDirectory(path.join(bin, 'ue4ss')),
      mods = path.join(ue, 'Mods');
    fs.mkdirSync(mods, { recursive: true });
    realDirectory(mods);
    const scripts = path.join(mods, mod, 'Scripts');
    fs.mkdirSync(scripts, { recursive: true });
    realDirectory(path.dirname(scripts));
    realDirectory(scripts);
    const nativeModRoot = path.join(mods, NATIVE_MOD);
    fs.mkdirSync(nativeModRoot, { recursive: true });
    realDirectory(nativeModRoot);
    const dlls = path.join(nativeModRoot, 'dlls');
    fs.mkdirSync(dlls, { recursive: true });
    realDirectory(dlls);
    if (!fs.existsSync(nativeTarget)) writeBytes(nativeTarget, nativeBytes);
    if (/[\r\n\x00]/.test(this.root)) throw Error('手札目录包含不支持的字符');
    writeBytes(path.join(scripts, 'main.lua'), this.script);
    writeBytes(
      path.join(ue, 'LICENSE'),
      fs.readFileSync(path.join(resources, 'runtime', 'ue4ss', 'LICENSE')),
    );
    const control = path.join(mods, 'yijian-mods.txt');
    writeBytes(control, Buffer.from(NATIVE_MOD + ' : 1\n' + mod + ' : 1\n'));
    let settings = fs.readFileSync(path.join(resources, 'runtime', 'ue4ss', 'UE4SS-settings.ini'), 'utf8');
    const values = {
      MajorVersion: '4',
      MinorVersion: '26',
      ConsoleEnabled: '0',
      GuiConsoleEnabled: '0',
      GuiConsoleVisible: '0',
      bUseUObjectArrayCache: 'false',
      EnableHotReloadSystem: '0',
      EnableAutoReloadingLuaMods: '0',
      ControllingModsTxt: 'Mods/yijian-mods.txt',
    };
    for (const [key, value] of Object.entries(values)) {
      const regex = new RegExp('^' + key + '\\s*=.*$', 'm');
      if (!regex.test(settings)) throw Error('组件设置项缺失：' + key);
      settings = settings.replace(regex, key + ' = ' + value);
    }
    writeBytes(path.join(ue, 'UE4SS-settings.ini'), Buffer.from(settings));
    writeBytes(
      marker,
      Buffer.from(
        JSON.stringify(
          {
            schema: 1,
            mod,
            root: this.root,
            version: provenance.version,
            protocol: PROTOCOL,
            nativeMod: NATIVE_MOD,
            unicodeSha256: native.sha256,
            installedAt: new Date(this.now()).toISOString(),
          },
          null,
          2,
        ),
      ),
    );
    this.hashCache.clear();
    return this.installation();
  }
  disable() {
    if (this.busy || this.loadQueued || !this.canStop()) throw Error('请先退出游戏，再停用接入组件');
    // This remains available after a game update; only our verified proxy is renamed.
    const game = this.getGame({ force: true }),
      bin = realDirectory(path.join(game.path, 'Wandering_Sword', 'Binaries', 'Win64'));
    const marker = json(path.join(bin, '.yijian-component.json'));
    if (!same(marker.root, this.root)) throw Error('组件不属于当前手札');
    const file = path.join(bin, 'dwmapi.dll');
    if (this.checkedHash(file) !== provenance.files['dwmapi.dll'])
      throw Error('接入组件已变化，不能自动停用');
    const destination = file + '.yijian-disabled';
    if (fs.existsSync(destination)) throw Error('已有停用副本，请先核对组件目录');
    this.timeline.stop();
    fs.renameSync(file, destination);
    return true;
  }
  connect(source) {
    const directory = realDirectory(source);
    if (
      /[\x00-\x1f]/.test(directory) ||
      !/^\d+$/.test(path.basename(path.dirname(directory))) ||
      path.basename(directory) !== 'SaveGames'
    )
      throw Error('请选择 Steam 账户下的 SaveGames 目录');
    const pathIssue = this.nativePathIssue(directory);
    if (pathIssue) throw Error(pathIssue);
    const writable =
      this.timeline.data.nativeProtocol === PROTOCOL && same(directory, this.timeline.data.source);
    if (!writable && !this.installation().installed) {
      writeBytes(path.join(this.root, 'config.txt'), Buffer.from('disabled\n'));
      this.grantBinding = '';
      this.guidanceSource = '';
      return;
    }
    if (!writable && path.basename(path.dirname(directory)) !== this.account())
      throw Error('存档目录与当前 Steam 账户不一致，已停止现场提醒');
    const grant = grantFrame({
      token: this.token,
      source: directory,
      root: this.root,
      revision: this.revision,
      build: provenance.gameBuild,
      epoch: crypto.randomUUID(),
      access: writable ? 'timeline' : 'observe',
    });
    writeBytes(path.join(this.root, 'config.txt'), grant.bytes);
    this.grantBinding = writable ? grant.binding : '';
    this.guidanceSource = directory;
  }
  assertReady() {
    if (this.disposed || this.blocked()) throw Error('请先完成未处理的完整存档恢复');
    if (this.timeline.data.nativeProtocol !== PROTOCOL || !this.grantBinding)
      throw Error('请保护存档并重新明确开启时间线自动保存');
    const installed = this.installation({ force: true });
    if (!installed.installed) throw Error(installed.reason);
    const source = this.timeline.data.source;
    if (path.basename(path.dirname(source)) !== this.account())
      throw Error('存档目录与当前 Steam 账户不一致，已停止存读档');
    const s = this.heartbeat();
    if (!s || s.token !== this.token || s.revision !== this.revision) {
      const e = Error('等待游戏连接，请重启游戏并进入存档');
      e.waiting = true;
      throw e;
    }
    if (!same(s.source || '', source)) throw Error('游戏连接的存档目录与手札不一致');
    if (!s.ready) {
      const e = Error(s.reason || '游戏暂时不能保存');
      e.skipped = true;
      throw e;
    }
    return s;
  }
  async request(id, verb, expected) {
    let s;
    try {
      s = this.assertReady();
      if (expected) writeBytes(path.join(this.root, 'expected.sav'), expected);
    } catch (e) {
      // No command can have reached the game yet. In particular, an in-place
      // heartbeat refresh may briefly be unreadable between the two guards.
      e.notDispatched = true;
      throw e;
    }
    const command = `${this.token}\t${s.session}\t${id}\t${verb}\t${Math.floor(this.now() / 1000) + 8}\t${expected ? 'owned' : 'empty'}\n`;
    for (let attempt = 0; ; attempt++) {
      try {
        writeBytes(path.join(this.root, 'command.txt'), commandFrame(this.token, command, this.grantBinding));
        break;
      } catch (e) {
        if (!e.notReplaced) throw e;
        // The Windows CRT briefly denies replacement while Lua reads the file.
        // Retry only an unpublished command, with a fresh readiness guard.
        if (attempt < 3 && e.syscall === 'rename' && ['EPERM', 'EACCES'].includes(e.code)) {
          await delay(50);
          try {
            const current = this.assertReady();
            if (current.session !== s.session) {
              const changed = Error('游戏连接已变化，请进入存档后再试');
              changed.waiting = true;
              throw changed;
            }
          } catch (guard) {
            guard.notDispatched = true;
            throw guard;
          }
        } else {
          const unavailable = Error('无法发送游戏接入指令，已保留存档；请稍后重试', { cause: e });
          unavailable.notDispatched = true;
          throw unavailable;
        }
      }
    }
    const deadline = performance.now() + (verb === 'load' ? 31000 : 14000);
    while (!this.disposed && performance.now() < deadline) {
      try {
        const r = json(path.join(this.root, 'response.json'));
        if (
          r.id === id &&
          r.token === this.token &&
          r.session === s.session &&
          Number.isSafeInteger(r.at) &&
          r.at * 1000 >= this.now() - 35000 &&
          r.at * 1000 <= this.now() + 2000
        ) {
          if ((verb === 'save' && r.status === 'saved') || (verb === 'load' && r.status === 'loaded'))
            return r;
          const e = Error(r.reason || '游戏没有完成操作');
          e.native = true;
          e.skipped = r.status === 'skipped';
          e.definite = ['skipped', 'rejected'].includes(r.status);
          throw e;
        }
      } catch (e) {
        if (e.native) throw e;
      }
      await delay(150);
    }
    throw Error('游戏接入超时，已停止操作并保留副本；请核对中断记录');
  }
  async saveUnlocked(kind) {
    const started = this.now();
    try {
      this.assertReady();
    } catch (e) {
      // This first guard precedes both durable intent and native dispatch.
      // A heartbeat refresh here must wait/retry just like the request guard.
      e.notDispatched = true;
      throw e;
    }
    const id = crypto.randomUUID(),
      expected = this.timeline.beginSave(id, kind);
    try {
      await this.request(id, 'save', expected);
      const receipt = readStable(path.join(this.root, 'receipts', id + '.sav'));
      const result = this.timeline.finishSave(id, receipt);
      fs.unlinkSync(path.join(this.root, 'receipts', id + '.sav'));
      this.error = '';
      this.nextSaveAt = Math.max(started + this.timeline.data.interval * 1000, this.now());
      return result;
    } catch (e) {
      if (e.definite || e.skipped || e.notDispatched) this.timeline.cancelUnwritten(id);
      throw e;
    }
  }
  async save(kind = 'manual') {
    if (this.quiescing || this.disposed) throw Error('手札正在退出，请等待当前操作完成');
    if (this.busy || this.loadQueued) throw Error('正在完成上一次存读档');
    this.busy = true;
    try {
      return await this.saveUnlocked(kind);
    } catch (e) {
      if (!e.skipped && !(e.waiting && e.notDispatched)) this.fail(e);
      throw e;
    } finally {
      this.busy = false;
    }
  }
  async loadConfirmed(id, protect, timeoutMs = 32000) {
    if (this.quiescing || this.disposed) throw Error('手札正在退出，请等待当前操作完成');
    if (this.loadQueued) throw Error('正在完成上一次存读档');
    const release = this.timeline.pin(id);
    this.loadQueued = true;
    const deadline = performance.now() + timeoutMs;
    try {
      while (this.busy) {
        if (this.quiescing || this.disposed) throw Error('手札正在退出，已取消等候读档');
        if (performance.now() >= deadline) throw Error('当前存读档仍未结束，请稍后重试读档');
        await delay(50);
      }
      // load performs fresh account/readiness/ownership checks and the full protection sequence.
      return await this.#loadUnlocked(id, protect);
    } finally {
      this.loadQueued = false;
      release();
    }
  }
  async load(id, protect) {
    if (this.loadQueued) throw Error('正在完成上一次存读档');
    return this.#loadUnlocked(id, protect);
  }
  async #loadUnlocked(id, protect) {
    if (this.quiescing || this.disposed) throw Error('手札正在退出，请等待当前操作完成');
    if (!safeId(id)) throw Error('历史节点编号无效');
    if (this.busy) throw Error('正在完成上一次存读档');
    const unpin = this.timeline.pin(id);
    this.busy = true;
    try {
      this.timeline.inspect(id);
      this.assertReady();
      const current = await this.saveUnlocked('before-load');
      const backup = protect();
      this.assertReady();
      const staged = this.timeline.stage(id),
        requestId = crypto.randomUUID();
      const expected = readStable(this.timeline.assertOwned());
      this.timeline.commit({
        ...this.timeline.data,
        pending: {
          type: 'load',
          id: requestId,
          beforeHash: this.timeline.data.ownerHash,
          targetHash: staged.record.hash,
          at: this.now(),
        },
      });
      await this.request(requestId, 'load', expected);
      this.timeline.commit({ ...this.timeline.data, pending: null });
      this.error = '';
      this.nextSaveAt = this.now() + this.timeline.data.interval * 1000;
      return { currentId: current.id, backupId: backup.id, record: staged.record };
    } catch (e) {
      if (!e.skipped && !(e.waiting && !this.timeline.data.pending)) this.fail(e);
      throw e;
    } finally {
      unpin();
      this.busy = false;
    }
  }
  recover() {
    if (this.busy || this.loadQueued) throw Error('存读档仍在进行');
    const p = this.timeline.data.pending;
    if (!p) throw Error('没有待核对的时间线操作');
    if (this.now() - p.at < 32000) throw Error('游戏请求尚未完全过期，请稍后再核对');
    if (p.type === 'save') {
      const file = path.join(this.root, 'receipts', p.id + '.sav');
      let receipt;
      try {
        const ack = json(path.join(this.root, 'response.json'));
        if (ack.id === p.id && ack.token === this.token && ack.status === 'saved') receipt = readStable(file);
      } catch {}
      if (receipt) {
        this.timeline.finishSave(p.id, receipt);
        fs.unlinkSync(file);
      } else this.timeline.cancelUnwritten(p.id);
    } else this.timeline.reconcileStage();
    this.timeline.stop();
    this.error = '';
    return this.summary();
  }
  fail(e) {
    this.error = e.message;
    try {
      this.timeline.stop();
    } catch {}
    this.notify({ type: 'error', text: '时间线已停止：' + e.message });
  }
  start() {
    if (!this.timer && !this.test) this.timer = setInterval(() => this.check(), 250);
  }
  reconcileEnvironment() {
    if (
      this.test ||
      this.busy ||
      this.loadQueued ||
      this.disposed ||
      this.quiescing ||
      this.timeline.data.pending ||
      this.blocked()
    )
      return false;
    if (!this.timeline.data.enabled) {
      // Steam may become available after the journal starts. Retry only the
      // installed component's read-only grant; never create timeline consent.
      if (
        this.timeline.data.source &&
        (!this.guidanceSource || !same(this.guidanceSource, this.timeline.data.source)) &&
        this.timeline.data.nativeProtocol !== PROTOCOL
      ) {
        try {
          if (this.installation().installed) this.connect(this.timeline.data.source);
        } catch {}
      }
      return false;
    }
    const installed = this.installation();
    if (installed.installed) return false;
    this.fail(Error(installed.reason || '游戏接入组件暂不可用'));
    return true;
  }
  async check() {
    if (
      this.busy ||
      this.loadQueued ||
      this.disposed ||
      this.quiescing ||
      !this.timeline.data.enabled ||
      this.now() < this.nextSaveAt ||
      this.timeline.data.pending ||
      this.blocked()
    )
      return;
    const pulse = this.heartbeat();
    if (!pulse || !pulse.ready) return;
    try {
      this.assertReady();
    } catch (e) {
      if (!e.skipped && !e.waiting) this.fail(e);
      return;
    }
    try {
      await this.save('auto');
      this.notify({ type: 'timeline', text: '' });
    } catch {}
  }
  summary() {
    const installed = this.installation(),
      s = this.heartbeat();
    let unavailable = this.disposed || this.blocked() ? '请先完成未处理的完整存档恢复' : '';
    if (installed.installed && !unavailable) {
      unavailable = this.guidanceAccountIssue(this.guidanceSource || this.timeline.data.source);
    }
    // Only presentation uses this short-lived availability snapshot. Every
    // native save, load, installation and launch keeps its own fresh guards.
    this.hintAvailability = {
      at: performance.now(),
      available: installed.installed && !unavailable,
    };
    const connected = this.connected(s);
    return {
      ...this.timeline.summary(),
      installed: installed.installed,
      connected,
      ready: installed.installed && !unavailable && connected && !!s.ready && !!this.grantBinding,
      busy: this.busy || this.loadQueued,
      quiescing: this.quiescing,
      reason:
        this.error ||
        (!installed.installed
          ? installed.reason
          : unavailable
            ? unavailable
            : connected
              ? s.reason || (this.grantBinding ? '游戏已连接，可保存进度' : '游戏已连接，现场提醒已开启')
              : '等待游戏连接，请重启游戏并进入存档'),
      error: this.error || this.timeline.error,
      pathIssue: this.nativePathIssue(),
      componentVersion: provenance.version,
    };
  }
  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
  }
  async quiesce(timeoutMs = 60000) {
    this.quiescing = true;
    const deadline = performance.now() + timeoutMs;
    while (this.busy || this.loadQueued) {
      if (performance.now() >= deadline) throw Error('存读档仍未结束，已取消退出；请核对当前操作');
      await delay(50);
    }
  }
}
module.exports = { GameBridge, activeSteamId, bridgeStateRoot };
