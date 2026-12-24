// [SID:5228] The shell's list column (the column of rows to the right of the icon bar), its frame drawn ONCE. The main window's sidebar (app-sidebar.tsx) and the paired window's wide menu (paired-chat/wide-menu.tsx) both take the frame
// from here, so the two cannot drift: a change to where the column stands, how its content scrolls or how far apart its rows are is one change in this file. What differs stays at the caller (the header, the rows,
// the top padding of a column that has no header).

/** where the column stands: the icon bar (nav-rail · w-14 = 3.5rem) holds the left edge, the column stands to the right of it (folded away it goes in behind the bar) */
export const LIST_COLUMN_FRAME = 'data-[side=left]:left-14 data-[side=left]:group-data-[collapsible=offcanvas]:left-[calc(3.5rem-var(--sidebar-width))]';

/** the column's scrolling content */
export const LIST_COLUMN_CONTENT = 'scrollbar-visible';

/** the one group of rows takes no padding of its own: the kit's column is 256 wide, rows 240 (8 each side) */
export const LIST_COLUMN_GROUP = 'p-0';

/** 4 between rows */
export const LIST_COLUMN_MENU = 'gap-1';
