/**
 * Client of the `productImport` callable: an insurer's PDF read into a draft of one product's rules,
 * reviewed and approved by someone else. Platform staff acting on an insurer give the session's reason.
 */
const READ_LONG = { timeout: 300000 }; // reading a long document can take a couple of minutes

export function createImportApi({ call, readReason, getContext }) {
  const reasonFor = async (tenantId) => {
    const c = getContext();
    return c && c.tenantId === tenantId && c.access === 'platform' ? readReason(tenantId) : undefined;
  };
  const go = async (tenantId, payload, options) => call('productImport', { tenantId, reason: await reasonFor(tenantId), ...payload }, options);
  return {
    importPdf: (tenantId, { line, fileName, pdf }) => go(tenantId, { action: 'import', line, fileName, pdf }, READ_LONG),
    list: (tenantId, line) => go(tenantId, { action: 'list', line }),
    get: (tenantId, id) => go(tenantId, { action: 'get', id }),
    update: (tenantId, id, config) => go(tenantId, { action: 'update', id, config }),
    rebase: (tenantId, id) => go(tenantId, { action: 'rebase', id }),
    submit: (tenantId, id, note) => go(tenantId, { action: 'submit', id, note }),
    withdraw: (tenantId, id) => go(tenantId, { action: 'withdraw', id }),
    approve: (tenantId, id, note) => go(tenantId, { action: 'approve', id, note }),
    sendBack: (tenantId, id, note) => go(tenantId, { action: 'sendBack', id, note }),
    discard: (tenantId, id) => go(tenantId, { action: 'discard', id }),
  };
}

/** The PDF as base64 (no data: URL prefix), refused above the server's limit. */
export const MAX_PDF_BYTES = 7 * 1024 * 1024;
export function readPdf(file) {
  return new Promise((resolve, reject) => {
    if (!file || !(file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) { reject(new Error('PDF_INVALID')); return; }
    if (file.size > MAX_PDF_BYTES) { reject(new Error('PDF_TOO_LARGE')); return; }
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error('PDF_INVALID'));
    r.readAsDataURL(file);
  });
}
