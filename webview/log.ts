// Log viewer UI. Keeps every received line in memory and draws only the rows that are on screen.
import { LEVELS, levelOf, parseLogLine } from '../src/core/log';
import type { Level, LogEntry } from '../src/core/log';
import type { LogFromWebview, LogToWebview } from '../src/logView';

declare function acquireVsCodeApi(): { postMessage(message: LogFromWebview): void; getState(): unknown; setState(state: unknown): void };

interface Row extends LogEntry {
	level: Level;
	/** Lower-cased "category message" for the text filter. */
	hay: string;
}

interface Saved {
	levels: Level[];
	hidden: string[];
	search: string;
}

const ROW = 20;
const OVERSCAN = 12;
const MAX_ROWS = 200_000;
const TRIM = 50_000;

const vscode = acquireVsCodeApi();
const saved = (vscode.getState() as Partial<Saved> | undefined) ?? {};
const app = document.getElementById('app') as HTMLElement;

const rows: Row[] = [];
let visible: number[] = [];
const counts: Record<Level, number> = { error: 0, warning: 0, display: 0, log: 0, verbose: 0 };
const categories = new Map<string, number>();
const levels = new Set<Level>(saved.levels ?? LEVELS);
const hidden = new Set<string>(saved.hidden ?? []);
let search = saved.search ?? '';
let follow = true;
let selected = -1;
let fileName = '';
let skipped = false;
let notice = '';
let popover = false;
let categoryFilter = '';

const LEVEL_UI: Record<Level, { label: string; icon: string }> = {
	error: { label: 'Errors', icon: 'error' },
	warning: { label: 'Warnings', icon: 'warning' },
	display: { label: 'Display', icon: 'info' },
	log: { label: 'Log', icon: 'output' },
	verbose: { label: 'Verbose', icon: 'ellipsis' },
};

const send = (message: LogFromWebview): void => vscode.postMessage(message);
const esc = (value: string): string => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const icon = (name: string): string => `<i class="codicon codicon-${name}" aria-hidden="true"></i>`;
const save = (): void => vscode.setState({ levels: [...levels], hidden: [...hidden], search } satisfies Saved);

// ---------------------------------------------------------------------------------------------------------------------
// Static shell
// ---------------------------------------------------------------------------------------------------------------------

app.innerHTML = `<div class="log">
	<div class="log-bar">
		<div class="levels" id="levels"></div>
		<div class="filter log-search">${icon('search')}<input id="search" type="text" placeholder="Filter text" spellcheck="false" autocomplete="off"></div>
		<button class="btn btn-quiet log-cat" id="cat-button" title="Show or hide log categories"></button>
		<span class="log-tools">
			<button class="icon-btn" id="follow" title="Follow new lines"></button>
			<button class="icon-btn" id="clear" title="Clear the view (the file is not changed)">${icon('clear-all')}</button>
			<button class="icon-btn" id="pick" title="Choose another log file">${icon('history')}</button>
			<button class="icon-btn" id="open" title="Open the log file in an editor">${icon('go-to-file')}</button>
		</span>
	</div>
	<div class="cat-pop hidden" id="cat-pop"></div>
	<div class="viewport" id="viewport" tabindex="0"><div class="sizer" id="sizer"><div class="rows" id="rows"></div></div></div>
	<div class="log-empty hidden" id="empty"></div>
	<div class="detail hidden" id="detail"></div>
	<div class="log-status" id="status"></div>
</div>`;

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const viewport = el('viewport');
const sizer = el('sizer');
const rowsEl = el('rows');
const searchInput = el<HTMLInputElement>('search');
searchInput.value = search;

// ---------------------------------------------------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------------------------------------------------

function passes(row: Row, needle: string): boolean {
	return levels.has(row.level) && !hidden.has(row.category) && (!needle || row.hay.includes(needle));
}

function refilter(): void {
	const needle = search.trim().toLowerCase();
	visible = [];
	for (let i = 0; i < rows.length; i++) {
		if (passes(rows[i], needle)) {
			visible.push(i);
		}
	}
	selected = -1;
	layout();
}

function recount(): void {
	LEVELS.forEach((l) => (counts[l] = 0));
	categories.clear();
	for (const row of rows) {
		counts[row.level]++;
		categories.set(row.category, (categories.get(row.category) ?? 0) + 1);
	}
}

function append(lines: string[]): void {
	const needle = search.trim().toLowerCase();
	let previous: LogEntry | undefined = rows[rows.length - 1];
	for (const line of lines) {
		const entry = parseLogLine(line, previous);
		const row: Row = { ...entry, level: levelOf(entry.verbosity), hay: `${entry.category} ${entry.message}`.toLowerCase() };
		previous = row;
		rows.push(row);
		counts[row.level]++;
		categories.set(row.category, (categories.get(row.category) ?? 0) + 1);
		if (passes(row, needle)) {
			visible.push(rows.length - 1);
		}
	}
	if (rows.length > MAX_ROWS) {
		// Keep memory bounded on very long sessions: drop the oldest lines.
		rows.splice(0, rows.length - MAX_ROWS + TRIM);
		skipped = true;
		recount();
		refilter();
		return;
	}
	layout();
}

// ---------------------------------------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------------------------------------

function rowHtml(index: number, position: number): string {
	const row = rows[index];
	return `<div class="row lv-${row.level}${position === selected ? ' selected' : ''}" data-pos="${position}"><span class="t">${row.time}</span><span class="c" title="${esc(row.category)}">${esc(row.category)}</span><span class="m">${esc(row.message)}</span></div>`;
}

function draw(): void {
	const first = Math.max(Math.floor(viewport.scrollTop / ROW) - OVERSCAN, 0);
	const last = Math.min(first + Math.ceil(viewport.clientHeight / ROW) + OVERSCAN * 2, visible.length);
	let html = '';
	for (let i = first; i < last; i++) {
		html += rowHtml(visible[i], i);
	}
	rowsEl.style.transform = `translateY(${first * ROW}px)`;
	rowsEl.innerHTML = html;
}

function layout(): void {
	sizer.style.height = `${visible.length * ROW}px`;
	if (follow) {
		viewport.scrollTop = viewport.scrollHeight;
	}
	draw();
	chrome();
}

function chrome(): void {
	el('levels').innerHTML = LEVELS.map((level) => {
		const ui = LEVEL_UI[level];
		return `<button class="level lv-${level}${levels.has(level) ? ' on' : ''}" data-level="${level}" aria-pressed="${levels.has(level)}" title="${levels.has(level) ? 'Hide' : 'Show'} ${ui.label.toLowerCase()}">${icon(ui.icon)}<span class="level-label">${ui.label}</span><span class="level-count">${counts[level]}</span></button>`;
	}).join('');

	const hiddenCount = [...hidden].filter((c) => categories.has(c)).length;
	el('cat-button').innerHTML = `${icon('filter')}<span>Categories</span>${hiddenCount ? `<span class="chip">${hiddenCount} hidden</span>` : ''}${icon('chevron-down')}`;
	el('follow').innerHTML = icon(follow ? 'debug-pause' : 'arrow-down');
	el('follow').title = follow ? 'Following new lines — click to pause' : 'Paused — click to jump to the end and follow';
	el('follow').classList.toggle('active', follow);

	const empty = el('empty');
	const message = notice || (rows.length === 0 ? `Waiting for ${esc(fileName || 'the log')}… It is written when the Unreal Editor or the game runs.` : visible.length === 0 ? 'No line matches the filters.' : '');
	empty.classList.toggle('hidden', !message);
	empty.innerHTML = message ? `${icon(notice ? 'info' : rows.length === 0 ? 'watch' : 'search')}<span>${message}</span>` : '';

	const shown = visible.length === rows.length ? `${rows.length} lines` : `${visible.length} of ${rows.length} lines`;
	el('status').innerHTML = notice
		? ''
		: `<button class="link" id="reveal" title="Reveal in file manager">${esc(fileName)}</button><span>${shown}</span>${skipped ? '<span>older lines are not shown</span>' : ''}`;

	if (popover) {
		drawPopover();
	}
}

function drawPopover(): void {
	const needle = categoryFilter.trim().toLowerCase();
	const list = [...categories.entries()]
		.filter(([name]) => name && (!needle || name.toLowerCase().includes(needle)))
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	const pop = el('cat-pop');
	const active = document.activeElement?.id === 'cat-search';
	pop.innerHTML = `<div class="cat-head">
			<div class="filter">${icon('search')}<input id="cat-search" type="text" placeholder="Find a category" value="${esc(categoryFilter)}" spellcheck="false"></div>
			<button class="btn btn-quiet" data-cat-all="show">All</button>
			<button class="btn btn-quiet" data-cat-all="hide">None</button>
		</div>
		<div class="cat-list">${
			list.length
				? list.map(([name, count]) => `<label class="cat-item"><input type="checkbox" data-cat="${esc(name)}" ${hidden.has(name) ? '' : 'checked'}><span class="cat-name">${esc(name)}</span><span class="cat-count">${count}</span></label>`).join('')
				: '<div class="muted cat-none">No categories yet.</div>'
		}</div>`;
	if (active) {
		const input = el<HTMLInputElement>('cat-search');
		input.focus();
		input.setSelectionRange(input.value.length, input.value.length);
	}
}

function showDetail(): void {
	const detail = el('detail');
	const row = selected >= 0 ? rows[visible[selected]] : undefined;
	detail.classList.toggle('hidden', !row);
	if (row) {
		detail.innerHTML = `<div class="detail-head"><span class="chip lv-${row.level}">${row.verbosity}</span><span class="c">${esc(row.category)}</span><span class="t">${row.time}</span><button class="icon-btn" id="detail-close" title="Close">${icon('close')}</button></div><pre>${esc(row.message)}</pre>`;
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------------------------------

let frame = 0;
viewport.addEventListener('scroll', () => {
	// Scrolling away from the end pauses following; scrolling back to it resumes.
	const atEnd = viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - ROW * 2;
	if (atEnd !== follow) {
		follow = atEnd;
		chrome();
	}
	cancelAnimationFrame(frame);
	frame = requestAnimationFrame(draw);
});

new ResizeObserver(() => layout()).observe(viewport);

app.addEventListener('click', (event) => {
	const target = event.target as HTMLElement;
	const level = target.closest<HTMLElement>('[data-level]')?.dataset.level as Level | undefined;
	if (level) {
		if (levels.has(level)) {
			levels.delete(level);
		} else {
			levels.add(level);
		}
		save();
		refilter();
		return;
	}
	const all = target.closest<HTMLElement>('[data-cat-all]')?.dataset.catAll;
	if (all) {
		const needle = categoryFilter.trim().toLowerCase();
		for (const name of categories.keys()) {
			if (!needle || name.toLowerCase().includes(needle)) {
				if (all === 'show') {
					hidden.delete(name);
				} else {
					hidden.add(name);
				}
			}
		}
		save();
		refilter();
		return;
	}
	const button = target.closest<HTMLElement>('button');
	switch (button?.id) {
		case 'cat-button':
			popover = !popover;
			el('cat-pop').classList.toggle('hidden', !popover);
			if (popover) {
				drawPopover();
				el<HTMLInputElement>('cat-search').focus();
			}
			return;
		case 'follow':
			follow = !follow;
			layout();
			return;
		case 'clear':
			rows.length = 0;
			skipped = false;
			recount();
			refilter();
			showDetail();
			return;
		case 'pick':
		case 'open':
		case 'reveal':
			send({ type: button.id });
			return;
		case 'detail-close':
			selected = -1;
			showDetail();
			draw();
			return;
	}
	const row = target.closest<HTMLElement>('.row');
	if (row) {
		const position = Number(row.dataset.pos);
		selected = position === selected ? -1 : position;
		showDetail();
		draw();
		return;
	}
	if (popover && !target.closest('#cat-pop')) {
		popover = false;
		el('cat-pop').classList.add('hidden');
	}
});

app.addEventListener('change', (event) => {
	const box = event.target as HTMLInputElement;
	const name = box.dataset?.cat;
	if (name !== undefined) {
		if (box.checked) {
			hidden.delete(name);
		} else {
			hidden.add(name);
		}
		save();
		refilter();
	}
});

app.addEventListener('input', (event) => {
	const input = event.target as HTMLInputElement;
	if (input.id === 'search') {
		search = input.value;
		save();
		refilter();
	} else if (input.id === 'cat-search') {
		categoryFilter = input.value;
		drawPopover();
	}
});

document.addEventListener('keydown', (event) => {
	if (event.key === 'Escape' && popover) {
		popover = false;
		el('cat-pop').classList.add('hidden');
	}
});

window.addEventListener('message', (event: MessageEvent<LogToWebview>) => {
	const message = event.data;
	if (message.type === 'reset') {
		rows.length = 0;
		fileName = message.file.split(/[\\/]/).pop() ?? message.file;
		skipped = message.skipped;
		notice = '';
		follow = true;
		recount();
		refilter();
		showDetail();
	} else if (message.type === 'lines') {
		append(message.lines);
	} else if (message.type === 'none') {
		rows.length = 0;
		notice = esc(message.reason);
		recount();
		refilter();
	}
});

chrome();
send({ type: 'ready' });
