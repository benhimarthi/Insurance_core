/** Client of the `discussion` callable: the internal thread of a case. Staff only: no platform reason (no case access). */
export function createDiscussionApi({ call }) {
  const d = (data, options) => call('discussion', data, options);
  return {
    list: (tenantId, caseId) => d({ action: 'list', tenantId, caseId }),
    people: (tenantId) => d({ action: 'people', tenantId }),
    post: (tenantId, caseId, { text, mentions, files, lang }) => d({ action: 'post', tenantId, caseId, text, mentions, files, lang }, { timeout: 120000 }),
    fileLink: (tenantId, caseId, commentId, index) => d({ action: 'fileLink', tenantId, caseId, commentId, index }),
  };
}

export const MAX_FILES = 3;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FILE_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp,.docx,.xlsx';
const TYPE_BY_EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

/** A chosen file as the callable takes it: { name, type, data (base64) }. */
export function readFile(file) {
  return new Promise((resolve, reject) => {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const type = Object.values(TYPE_BY_EXT).includes(file.type) ? file.type : TYPE_BY_EXT[ext];
    if (!type) { reject(new Error('FILE_TYPE')); return; }
    if (file.size > MAX_FILE_BYTES) { reject(new Error('FILE_TOO_LARGE')); return; }
    const r = new FileReader();
    r.onload = () => resolve({ name: file.name, type, data: String(r.result).replace(/^data:[^,]*,/, ''), size: file.size });
    r.onerror = () => reject(new Error('FILE_TYPE'));
    r.readAsDataURL(file);
  });
}
