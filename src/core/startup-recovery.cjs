'use strict';
// This module can replace only the assistant's journal. It never creates Saves,
// Timeline or GameBridge, and never interprets an imported game path as a target.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateState, defaults, atomicWrite, MAX_JOURNAL_BYTES } = require('./store.cjs');
const migration = require('./migration.cjs');
const collection = require('./protection-collection.cjs');
const { readVolumeSet, MAX_SET_COMPONENTS } = require('./complete-migration.cjs');
const { MARKER, safeDirectory, isolation, isolationMarkerFiles } = require('./data-layout.cjs');
const MAX_PACKAGE_BYTES = Math.max(
  collection.MAX_BYTES + 256 * 1024 + 52,
  migration.DEFAULT_LIMITS.totalBytes + migration.DEFAULT_LIMITS.manifestBytes + 53,
);
const VOLUME_PART_NAME = /^part-\d{4}\.yijian-protection$/i;
const clone = (value) => JSON.parse(JSON.stringify(value));
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const check = (condition, message) => {
  if (!condition) throw Error(message);
};
function stamp(stat) {
  return ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map((key) => String(stat[key])).join(':');
}
function fileSnapshot(file, { optional = false, maxBytes } = {}) {
  safeDirectory(path.dirname(file));
  let stat;
  try {
    stat = fs.lstatSync(file, { bigint: true });
  } catch (e) {
    if (optional && e.code === 'ENOENT') return null;
    throw e;
  }
  check(stat.isFile() && !stat.isSymbolicLink(), '恢复资料不能使用链接文件或目录');
  const limitMessage =
    maxBytes !== undefined && maxBytes <= MAX_JOURNAL_BYTES
      ? '手札文件超过 32 MB，请重新选择正确的导出文件'
      : '恢复文件大小超过上限，请重新选择正确的导出文件';
  check(maxBytes === undefined || stat.size <= BigInt(maxBytes), limitMessage);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const hash = crypto.createHash('sha256'),
    buffer = Buffer.alloc(64 * 1024);
  try {
    check(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(stat), '资料打开时发生变化，请重新选择');
    let bytes,
      total = 0;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null))) {
      total += bytes;
      check(maxBytes === undefined || total <= maxBytes, limitMessage);
      hash.update(buffer.subarray(0, bytes));
    }
    check(
      stamp(fs.fstatSync(fd, { bigint: true })) === stamp(stat) &&
        stamp(fs.lstatSync(file, { bigint: true })) === stamp(stat),
      '资料读取时发生变化，请重新选择',
    );
    safeDirectory(path.dirname(file));
    return {
      file: path.resolve(file),
      stamp: stamp(stat),
      sha256: hash.digest('hex'),
      bytes: Number(stat.size),
    };
  } finally {
    fs.closeSync(fd);
  }
}
function writeRawAtomic(file, bytes) {
  const dir = safeDirectory(path.dirname(file));
  const tmp = path.join(dir, `.${path.basename(file)}.${crypto.randomUUID()}.rollback.tmp`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw error;
  }
}
function sameSnapshots(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
const PROFILE_FIELDS = [
  'id',
  'name',
  'stage',
  'stageConfirmed',
  'checks',
  'favorites',
  'goals',
  'notes',
  'noteRevisions',
  'createdAt',
  'updatedAt',
  'craftList',
  'previousCraftList',
  'previousCraftChoices',
  'craftPlans',
  'craftChoices',
  'activeCraftPlanId',
  'previousCraftContext',
  'reserveCraftDraft',
  'recentSearches',
  'savedSearches',
  'journey',
  'journalEntries',
  'journalDrafts',
  'journalTrash',
  'journalRevisions',
  'intentDrafts',
  'journeyTrash',
  'resourcePriority',
  'reservations',
  'allocations',
];
function localJournal(incoming, ids) {
  validateState(incoming, ids);
  const settings = defaults().settings;
  Object.assign(settings, {
    autoBackup: false,
    savePath: '',
    steamPath: '',
    offerAutoSaveOnStart: false,
    companionEnabled: false,
    spoiler: incoming.settings.spoiler,
  });
  for (const key of ['readingScale', 'compactOpacity', 'companionPosition', 'companionSections'])
    if (incoming.settings[key] !== undefined) settings[key] = incoming.settings[key];
  const profiles = incoming.profiles.map((profile) => {
    const copy = Object.fromEntries(
      PROFILE_FIELDS.filter((key) => profile[key] !== undefined).map((key) => [key, clone(profile[key])]),
    );
    return { ...copy, saveSlot: '', referenceMode: 'none' };
  });
  return validateState(
    {
      schema: 1,
      activeProfileId: incoming.activeProfileId,
      profiles,
      settings,
      updatedAt: incoming.updatedAt || '1970-01-01T00:00:00.000Z',
    },
    ids,
  );
}
async function removeOwnStage(directory, identity) {
  // A unique, caller-created staging tree only; unknown objects are preserved.
  async function inspect(root) {
    safeDirectory(root);
    for (const item of await fsp.readdir(root, { withFileTypes: true })) {
      const file = path.join(root, item.name),
        stat = await fsp.lstat(file);
      check(!stat.isSymbolicLink(), '临时目录包含链接，已保留');
      if (stat.isDirectory()) await inspect(file);
      else check(stat.isFile(), '临时目录包含未知对象，已保留');
    }
  }
  try {
    const originalRoot = async () => {
      const stat = await fsp.lstat(directory, { bigint: true });
      check(
        stat.isDirectory() &&
          !stat.isSymbolicLink() &&
          stat.dev === identity.dev &&
          stat.ino === identity.ino,
        '临时目录已被替换，已保留',
      );
    };
    await originalRoot();
    await inspect(directory);
    await originalRoot();
    await fsp.rm(directory, { recursive: true });
  } catch {
    /* A replaced or linked object is never followed or removed. */
  }
}
class StartupRecovery {
  constructor(dataRoot, catalog, { write = atomicWrite } = {}) {
    this.root = safeDirectory(dataRoot);
    this.ids = new Set(catalog.entries.map((entry) => entry.id));
    this.write = write;
    this.originals = this.snapshotOriginals();
    this.pending = null;
    this.busy = false;
  }
  snapshotOriginals() {
    return ['journal.json', 'journal.json.previous'].map((name) =>
      fileSnapshot(path.join(this.root, name), { optional: true }),
    );
  }
  status() {
    return {
      directory: this.root,
      originals: ['journal.json', 'journal.json.previous'],
      message: '当前手札和上一份记录都无法读取。原件仍在本机，尚未替换。',
    };
  }
  async readSelection(mode, selection) {
    check(['json', 'protection', 'volumes'].includes(mode), '恢复资料类型无效');
    check(
      typeof selection === 'string' && selection.length > 0 && selection.length <= 4000,
      '请选择恢复资料',
    );
    if (mode === 'json') {
      const before = fileSnapshot(selection, { maxBytes: MAX_JOURNAL_BYTES });
      let incoming;
      try {
        incoming = JSON.parse(fs.readFileSync(selection, 'utf8').replace(/^\uFEFF/, ''));
      } catch {
        throw Error('这份 JSON 手札无法读取，请重新选择手札导出的完整 JSON 文件');
      }
      const state = localJournal(incoming, this.ids);
      check(
        sameSnapshots(before, fileSnapshot(selection, { maxBytes: MAX_JOURNAL_BYTES })),
        '手札在校验时发生变化，请重新选择',
      );
      return {
        state,
        sources: [before],
        createdAt: incoming.updatedAt || '',
        kind: 'JSON 手札',
        ignoredBackups: 0,
        ignoredNodes: 0,
      };
    }
    let volumeDirectory = null;
    if (mode === 'volumes') {
      volumeDirectory = safeDirectory(selection);
    } else if (mode === 'protection') {
      const parent = safeDirectory(path.dirname(selection));
      const base = path.basename(selection);
      const siblingReceipt = path.join(parent, 'transfer.json');
      const hasReceipt = !!fs.lstatSync(siblingReceipt, { throwIfNoEntry: false });
      if (VOLUME_PART_NAME.test(base)) {
        check(
          hasReceipt,
          '这是分卷保护包的一部分，缺少分卷清单 transfer.json，无法单独恢复；请选择完整的分卷目录',
        );
        volumeDirectory = parent;
      }
    }
    const boundary = {
      assertSeparated: (target) =>
        safeDirectory(
          volumeDirectory && path.resolve(target) === path.resolve(volumeDirectory)
            ? target
            : path.dirname(target),
        ),
    };
    const sources = [];
    let files = [selection];
    let receipt;
    if (volumeDirectory) {
      sources.push(fileSnapshot(path.join(volumeDirectory, 'transfer.json'), { maxBytes: 1024 * 1024 }));
      ({ files, receipt } = await readVolumeSet({ archives: boundary, directory: volumeDirectory }));
      if (mode === 'protection') {
        const chosenStat = fs.lstatSync(selection, { bigint: true });
        check(chosenStat.isFile() && !chosenStat.isSymbolicLink(), '恢复资料不能使用链接文件或目录');
        check(
          files.some((item) => {
            const stat = fs.lstatSync(item, { bigint: true });
            return stat.isFile() && !stat.isSymbolicLink() && stat.dev === chosenStat.dev && stat.ino === chosenStat.ino;
          }),
          '所选分卷不在当前目录的分卷清单中，请选择完整的分卷目录',
        );
      }
    }
    const working = path.join(this.root, 'journal-recovery-work');
    if (!fs.existsSync(working)) fs.mkdirSync(working);
    safeDirectory(working);
    const stage = await fsp.mkdtemp(path.join(working, 'verify-'));
    const stageIdentity = await fsp.lstat(stage, { bigint: true });
    let state,
      stateHash,
      createdAt = '',
      ignoredBackups = 0,
      ignoredNodes = 0,
      totalComponents = 0;
    try {
      for (const [index, file] of files.entries()) {
        const source = fileSnapshot(file, { maxBytes: MAX_PACKAGE_BYTES });
        const part = receipt?.parts[index];
        sources.push(source);
        if (part) check(source.sha256 === part.sha256 && source.bytes === part.bytes, '分卷在校验时发生变化');
        const partStage = await fsp.mkdtemp(path.join(stage, 'part-' + index + '-'));
        const partStageIdentity = await fsp.lstat(partStage, { bigint: true });
        let partError;
        try {
          // Extraction previews every inner package before any current component supplies a journal.
          const components = (await collection.isCollection(file))
            ? (
                await collection.scanCollection({
                  file,
                  extractionDirectory: path.join(partStage, 'collection'),
                  expectedFileSha256: source.sha256,
                  expectedBytes: source.bytes,
                })
              ).components
            : [
                {
                  file,
                  sha256: source.sha256,
                  preview: await migration.previewProtection({
                    file,
                    expectedFileSha256: source.sha256,
                    expectedBytes: source.bytes,
                  }),
                },
              ];
          totalComponents += components.length;
          check(totalComponents <= MAX_SET_COMPONENTS, '分卷内包总数超限');
          if (receipt?.schema === 2)
            check(components.length === part.roles.length, '分卷角色数量与实际内包不一致');
          for (const [componentIndex, component] of components.entries()) {
            const { preview } = component;
            ignoredBackups += preview.backups.length;
            ignoredNodes += preview.nodes;
            const primary = index === 0 && componentIndex === 0;
            if (receipt?.schema === 2 && primary)
              check(component.sha256 === receipt.current.componentSha256, '当前手札主件 SHA-256 校验失败');
            if (!primary && part?.roles?.[componentIndex] !== 'current') continue;
            const imported = await migration.importProtection({
              file: component.file,
              targetDirectory: path.join(partStage, 'current-' + componentIndex),
              expectedPackageHash: preview.packageHash,
            });
            const history = await migration.readHistory({ directory: imported.directory });
            if (receipt?.schema === 2)
              check(
                migration.portableJournalSha256(history.journal) === receipt.current.journalSha256,
                '分卷的当前手札便携摘要不一致',
              );
            const candidate = localJournal(history.journal, this.ids),
              candidateHash = digest(migration.canonicalJSON(candidate));
            check(stateHash === undefined || stateHash === candidateHash, '分卷包含不同的当前手札，请重新选择');
            if (primary) {
              state = candidate;
              stateHash = candidateHash;
              createdAt = history.createdAt || preview.createdAt;
            }
          }
        } catch (error) {
          partError = error;
          throw error;
        } finally {
          await removeOwnStage(partStage, partStageIdentity);
          if (!partError && fs.lstatSync(partStage, { throwIfNoEntry: false }))
            throw Error('分卷临时校验目录未能及时清理，请检查磁盘后重试');
        }
      }
      const after = sources.map((source, index) =>
        fileSnapshot(source.file, {
          maxBytes: receipt && index === 0 ? 1024 * 1024 : MAX_PACKAGE_BYTES,
        }),
      );
      check(sameSnapshots(sources, after), '保护资料在校验时发生变化，请重新选择');
      return {
        state,
        sources,
        createdAt,
        kind: volumeDirectory ? '完整分卷保护包' : '完整保护包',
        ignoredBackups,
        ignoredNodes,
      };
    } finally {
      await removeOwnStage(stage, stageIdentity);
    }
  }
  async preview(mode, selection) {
    check(!this.busy, '正在校验恢复资料，请稍候');
    this.busy = true;
    this.pending = null;
    try {
      const value = await this.readSelection(mode, selection),
        token = crypto.randomUUID();
      this.pending = { ...value, mode, selection, token };
      return this.previewSummary(path.basename(selection));
    } finally {
      this.busy = false;
    }
  }
  async prepareNew() {
    check(!this.busy, '正在处理恢复资料，请稍候');
    this.busy = true;
    this.pending = null;
    try {
      // Defaults are created only in memory after the explicit new-journal
      // choice. Corrupt bytes never become defaults or a valid saved journal.
      const state = localJournal(defaults(), this.ids);
      this.pending = {
        state,
        sources: [],
        mode: 'new',
        token: crypto.randomUUID(),
        kind: '新手札（空白开始）',
        createdAt: state.updatedAt,
        ignoredBackups: 0,
        ignoredNodes: 0,
      };
      return this.previewSummary('不使用导出文件');
    } finally {
      this.busy = false;
    }
  }
  previewSummary(sourceName) {
    const value = this.pending;
    return {
      token: value.token,
      intent: value.mode === 'new' ? 'new' : 'restore',
      kind: value.kind,
      sourceName,
      createdAt: value.createdAt,
      profiles: value.state.profiles.map((profile) => ({
        name: profile.name,
        stage: profile.stage,
        goals: profile.goals.length,
        entries: profile.journalEntries?.length || 0,
        drafts: profile.journalDrafts?.length || 0,
        arrangementDrafts: profile.intentDrafts?.length || 0,
        deletedEntries: profile.journalTrash?.length || 0,
        recordVersions: profile.journalRevisions?.length || 0,
        noteVersions: profile.noteRevisions?.length || 0,
        removedArrangements: profile.journeyTrash?.length || 0,
      })),
      ignoredBackups: value.ignoredBackups,
      ignoredNodes: value.ignoredNodes,
    };
  }
  async confirm(token) {
    check(!this.busy, '正在恢复手札，请稍候');
    check(this.pending && token === this.pending.token, '恢复预览已失效，请重新选择并校验');
    this.busy = true;
    try {
      const pending = this.pending,
        fresh =
          pending.mode === 'new'
            ? { ...pending, state: validateState(clone(pending.state), this.ids) }
            : await this.readSelection(pending.mode, pending.selection);
      check(
        sameSnapshots(pending.sources, fresh.sources) &&
          digest(JSON.stringify(pending.state)) === digest(JSON.stringify(fresh.state)),
        '资料在预览后发生变化，请重新选择并确认',
      );
      check(
        sameSnapshots(this.originals, this.snapshotOriginals()),
        '本机原件在预览后发生变化；已停止替换，请退出并重新启动',
      );
      const id = crypto.randomUUID(),
        retainedDirectory = 'journal-recovery-' + id,
        retained = path.join(this.root, retainedDirectory);
      fs.mkdirSync(retained);
      for (const original of this.originals.filter(Boolean)) {
        const output = path.join(retained, path.basename(original.file));
        fs.copyFileSync(original.file, output, fs.constants.COPYFILE_EXCL);
        const fd = fs.openSync(output, 'r+');
        try {
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        const verified = fileSnapshot(output);
        check(
          verified.sha256 === original.sha256 && verified.bytes === original.bytes,
          '损坏原件的保护副本校验失败；原件未替换，请检查磁盘后重试',
        );
      }
      const existingMarkers = isolationMarkerFiles(this.root).map((file) => {
        const snap = fileSnapshot(file, { maxBytes: 4096 });
        return { ...snap, raw: fs.readFileSync(file) };
      });
      for (const existing of existingMarkers) {
        const output = path.join(retained, path.basename(existing.file));
        fs.copyFileSync(existing.file, output, fs.constants.COPYFILE_EXCL);
        const fd = fs.openSync(output, 'r+');
        try {
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        const verified = fileSnapshot(output, { maxBytes: 4096 });
        check(
          verified.sha256 === existing.sha256 && verified.bytes === existing.bytes,
          '原有隔离记录的保护副本校验失败；原件未替换，请检查磁盘后重试',
        );
      }
      const marker = {
        schema: 1,
        disableAutoDiscovery: true,
        timelineDirectory: 'game-timeline-recovered-' + id,
        bridgeDirectory: 'game-bridge-recovered-' + id,
        retainedDirectory,
      };
      this.write(path.join(retained, 'receipt.json'), {
        schema: 1,
        mode: pending.mode === 'new' ? 'new' : 'restore',
        originals: this.originals
          .filter(Boolean)
          .map(({ file, sha256, bytes }) => ({ name: path.basename(file), sha256, bytes })),
        ...(existingMarkers.length
          ? {
              preservedMarkers: existingMarkers.map(({ file, sha256, bytes }) => ({
                name: path.basename(file),
                sha256,
                bytes,
              })),
            }
          : {}),
        targetMarker: marker,
        recoveredAt: new Date().toISOString(),
      });
      // The durable isolation gate precedes replacement, so a crash cannot
      // reopen recovered notes with old machine paths or native permissions.
      const primaryMarker = path.join(this.root, MARKER);
      const beforePrimary = existingMarkers.find(
        (item) => path.resolve(item.file) === path.resolve(primaryMarker),
      );
      const extraMarkers = existingMarkers.filter(
        (item) => path.resolve(item.file) !== path.resolve(primaryMarker),
      );
      const currentPrimarySnap = fileSnapshot(primaryMarker, { optional: true, maxBytes: 4096 });
      check(
        beforePrimary
          ? sameSnapshots(
              { file: beforePrimary.file, stamp: beforePrimary.stamp, sha256: beforePrimary.sha256, bytes: beforePrimary.bytes },
              currentPrimarySnap,
            )
          : currentPrimarySnap === null,
        '恢复隔离记录在写入前发生变化，已停止替换',
      );
      this.write(primaryMarker, marker, true);
      const writtenPrimary = fs.lstatSync(primaryMarker, { bigint: true, throwIfNoEntry: false });
      if (extraMarkers.length) {
        try {
          for (const extra of extraMarkers) {
            const currentExtraSnap = fileSnapshot(extra.file, { optional: true, maxBytes: 4096 });
            check(
              sameSnapshots(
                { file: extra.file, stamp: extra.stamp, sha256: extra.sha256, bytes: extra.bytes },
                currentExtraSnap,
              ),
              '恢复隔离记录在写入前发生变化，已停止替换',
            );
            this.write(extra.file, marker, true);
          }
        } catch (secondError) {
          // Roll back the primary marker only if it still matches what this attempt wrote.
          try {
            const stat = writtenPrimary
              ? fs.lstatSync(primaryMarker, { bigint: true, throwIfNoEntry: false })
              : null;
            const stillOurs =
              stat &&
              stat.isFile() &&
              !stat.isSymbolicLink() &&
              stamp(stat) === stamp(writtenPrimary);
            if (stillOurs) {
              if (beforePrimary) writeRawAtomic(primaryMarker, beforePrimary.raw);
              else fs.unlinkSync(primaryMarker);
            }
          } catch (rollbackError) {
            secondError.cleanupDiagnostic = rollbackError.message;
          }
          throw secondError;
        }
      }
      check(
        sameSnapshots(this.originals, this.snapshotOriginals()),
        '本机原件在保护复制时发生变化，已停止替换',
      );
      this.write(path.join(this.root, 'journal.json'), fresh.state, true);
      const saved = validateState(
        JSON.parse(fs.readFileSync(path.join(this.root, 'journal.json'), 'utf8')),
        this.ids,
      );
      check(
        digest(JSON.stringify(saved)) === digest(JSON.stringify(fresh.state)),
        '恢复写入未通过核对，请退出重启；保护原件仍在本机',
      );
      this.pending = null;
      return { retainedDirectory: retained, mode: pending.mode === 'new' ? 'new' : 'restore' };
    } finally {
      this.busy = false;
    }
  }
}
function recoveryError(error) {
  if (
    error?.code === 'ENOSPC' ||
    error?.code === 'EACCES' ||
    error?.code === 'EPERM' ||
    error?.code === 'EROFS'
  )
    return '恢复未完成：请检查本机数据目录的写入权限和磁盘空间，再重试。原件与已生成的保护副本仍保留。';
  const message = error?.message || '';
  if (/^[\x00-\x7F]+$/.test(message))
    return '这份恢复资料未通过完整校验。请重新选择手札导出的 JSON、完整保护包或同一次导出的全部分卷；当前手札原件未替换。';
  return message || '恢复未完成，请重新选择资料后重试；原件仍保留。';
}
module.exports = { StartupRecovery, isolation, recoveryError, safeDirectory, fileSnapshot, MARKER };
