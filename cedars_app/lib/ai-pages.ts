/** App pages by path, for the assistant's prompt and the AI Chats list. Client-safe. */
export const PAGE_NAMES: Record<string, string> = {
  '/': 'Home',
  '/business-plans': 'Business plans',
  '/tual': 'TUAL',
  '/programs': 'Programs and Claims',
  '/evaluation': 'Evaluation',
  '/cet': 'CET sandbox',
  '/data': 'Data Explorer',
  '/developers': 'API',
  '/chats': 'AI Chats',
};

export const pageName = (p: string | null | undefined) => PAGE_NAMES[`/${String(p ?? '').split('/')[1] ?? ''}`] ?? 'Home';
