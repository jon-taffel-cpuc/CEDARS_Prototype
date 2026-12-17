/** Main navigation, in the prototype's order, with its icons (24px viewBox, stroke). */

export type NavItem = { href: string; label: string; icon: React.ReactNode };

const I = ({ children, sw = 2 }: { children: React.ReactNode; sw?: number }) => (
  <svg
    viewBox="0 0 24 24"
    width="20"
    height="20"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth={sw}
    strokeLinecap="round"
    strokeLinejoin="round"
    className="flex-none"
  >
    {children}
  </svg>
);

export const NAV: NavItem[] = [
  {
    href: '/',
    label: 'Home',
    icon: (
      <I>
        <path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />
      </I>
    ),
  },
  {
    href: '/business-plans',
    label: 'Business plans',
    icon: (
      <I>
        <path d="M7 5h13a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5" />
        <path d="M3 18V5a2 2 0 0 1 4 0v13a2 2 0 0 0-4 0 2 2 0 0 0 2 2" />
        <path d="M10.5 8.5h7v8h-7zM14 8.5v3.5M10.5 12.5h1.5M14 16.5v-2" strokeWidth="1.5" />
      </I>
    ),
  },
  {
    href: '/tual',
    label: 'TUAL',
    icon: (
      <I>
        <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
        <circle cx="15" cy="6" r="2" />
        <circle cx="9" cy="12" r="2" />
        <circle cx="17" cy="18" r="2" />
      </I>
    ),
  },
  {
    href: '/programs',
    label: 'Programs and Claims',
    icon: (
      <I>
        <path d="M3.5 17.5a8.5 8.5 0 1 1 17 0" />
        <path d="M12 17.5l4.2-5.2" />
        <circle cx="12" cy="17.5" r="1.2" fill="currentColor" />
        <path d="M6.2 11.2l1.2 1M12 8.2v1.5M17.8 11.2l-1.2 1" />
      </I>
    ),
  },
  {
    href: '/evaluation',
    label: 'Evaluation',
    icon: (
      <I>
        <circle cx="10.5" cy="10.5" r="7" />
        <path d="M15.5 15.5L21 21" />
        <path d="M7 13l2.3-2.6 2 1.6L14 8.2" strokeWidth="1.7" />
      </I>
    ),
  },
  {
    href: '/cet',
    label: 'CET sandbox',
    icon: (
      <I>
        <rect x="4.5" y="2.5" width="15" height="19" rx="2.5" />
        <rect x="7.5" y="5.5" width="9" height="4" rx="1" />
        <path d="M8.5 13.5h.01M12 13.5h.01M15.5 13.5h.01M8.5 17.5h.01M12 17.5h.01M15.5 13.5v4" strokeWidth="2.4" />
      </I>
    ),
  },
  {
    href: '/data',
    label: 'Data Explorer',
    icon: (
      <I>
        <ellipse cx="12" cy="6" rx="8" ry="3" />
        <path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
      </I>
    ),
  },
  {
    href: '/developers',
    label: 'API',
    icon: (
      <I>
        <path d="M8 6l-5 6 5 6M16 6l5 6-5 6" />
        <path d="M13.5 4.5l-3 15" strokeWidth="1.7" />
      </I>
    ),
  },
];

export const NAV_AI: NavItem = {
  href: '/chats',
  label: 'AI Chats',
  icon: (
    <I>
      <path d="M20 12.5a7.5 7.5 0 0 1-11 6.6L4 20.5l1.4-4.6A7.5 7.5 0 1 1 20 12.5z" />
      <path d="M12.5 8.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z" fill="currentColor" strokeWidth="1" />
    </I>
  ),
};
