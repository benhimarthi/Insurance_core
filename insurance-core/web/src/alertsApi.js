/** Client of the `alerts` callable (platform team; platform-wide, so no insurer and no reason dialog). */
export function createAlertsApi({ call }) {
  const a = (payload) => call('alerts', payload);
  return {
    get: () => a({ action: 'get' }),
    setRecipients: ({ emails, reason }) => a({ action: 'setRecipients', emails, reason }),
    sendTest: ({ to } = {}) => a({ action: 'sendTest', to }),
  };
}
