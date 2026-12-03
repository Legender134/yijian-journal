'use strict';

function resolveReferenceMode(profile) {
  const mode = profile?.referenceMode;
  if (mode === 'none') return 'none';
  return mode === 'slot' || (!mode && profile?.saveSlot) ? 'slot' : 'latest';
}

function selectReferenceFile(profile, scan) {
  const mode = resolveReferenceMode(profile);
  if (mode === 'none') return { mode, file: null, preferredSlot: '', missingReason: '' };
  const preferredSlot = mode === 'slot' ? profile.saveSlot || '' : '';
  const file = scan.files.find((f) => f.metadata && (mode === 'latest' || f.name === preferredSlot)) || null;
  const missingReason = file ? '' : mode === 'slot' ? '固定参照不存在或暂时无法解析' : '尚无有效游戏存档';
  return { mode, file, preferredSlot, missingReason };
}

module.exports = { resolveReferenceMode, selectReferenceFile };
