// Presentation only. Neither part is used for routing or mention delivery.
export const agentPath = (account, name) => '@' + account.replace(/^@/, '') + '/' + name
