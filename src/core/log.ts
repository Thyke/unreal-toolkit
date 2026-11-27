// Parsing Unreal log lines (Saved/Logs/*.log). Shared by the extension host, the log webview and the tests.

export type Verbosity = 'Fatal' | 'Error' | 'Warning' | 'Display' | 'Log' | 'Verbose' | 'VeryVerbose';

export const VERBOSITIES: Verbosity[] = ['Fatal', 'Error', 'Warning', 'Display', 'Log', 'Verbose', 'VeryVerbose'];

export interface LogEntry {
	/** "05.30.12:345" — the time of day part of the stamp; empty for lines without one. */
	time: string;
	category: string;
	verbosity: Verbosity;
	message: string;
}

// [2026.11.27-05.30.12:345][  0]LogInit: Display: Running engine for game: Starfall
const STAMPED = /^\[\d{4}\.\d{2}\.\d{2}-(\d{2}\.\d{2}\.\d{2}:\d{3})\]\[\s*\d+\]([A-Za-z_][\w.]{0,80}): (?:(Fatal|Error|Warning|Display|Verbose|VeryVerbose): )?(.*)$/;
// LogInit: Display: …   (the first lines of a log are written before the clock is available)
const UNSTAMPED = /^(Log[A-Za-z0-9_]{1,60}): (?:(Fatal|Error|Warning|Display|Verbose|VeryVerbose): )?(.*)$/;
const STAMP_ONLY = /^\[\d{4}\.\d{2}\.\d{2}-(\d{2}\.\d{2}\.\d{2}:\d{3})\]\[\s*\d+\](.*)$/;

/**
 * Parses one line. A line that does not start a new entry (a continuation of a multi-line message, a callstack
 * frame) inherits category and verbosity from the entry before it.
 */
export function parseLogLine(line: string, previous?: LogEntry): LogEntry {
	let m = STAMPED.exec(line);
	if (m) {
		return { time: m[1], category: m[2], verbosity: (m[3] as Verbosity | undefined) ?? 'Log', message: m[4] };
	}
	m = UNSTAMPED.exec(line);
	if (m) {
		return { time: '', category: m[1], verbosity: (m[2] as Verbosity | undefined) ?? 'Log', message: m[3] };
	}
	m = STAMP_ONLY.exec(line);
	if (m) {
		return { time: m[1], category: previous?.category ?? '', verbosity: previous?.verbosity ?? 'Log', message: m[2] };
	}
	return { time: '', category: previous?.category ?? '', verbosity: previous?.verbosity ?? 'Log', message: line };
}

/** Coarser levels used by the filter buttons. */
export type Level = 'error' | 'warning' | 'display' | 'log' | 'verbose';

export const LEVELS: Level[] = ['error', 'warning', 'display', 'log', 'verbose'];

export function levelOf(verbosity: Verbosity): Level {
	switch (verbosity) {
		case 'Fatal':
		case 'Error':
			return 'error';
		case 'Warning':
			return 'warning';
		case 'Display':
			return 'display';
		case 'Verbose':
		case 'VeryVerbose':
			return 'verbose';
		default:
			return 'log';
	}
}

/** Picks the text encoding from the first bytes of a log file. */
export function detectEncoding(head: Uint8Array): { encoding: 'utf-8' | 'utf-16le'; bom: number } {
	if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) {
		return { encoding: 'utf-16le', bom: 2 };
	}
	if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
		return { encoding: 'utf-8', bom: 3 };
	}
	// UTF-16 without a byte-order mark: every other byte of ASCII text is zero.
	if (head.length >= 4 && head[1] === 0 && head[3] === 0 && head[0] !== 0) {
		return { encoding: 'utf-16le', bom: 0 };
	}
	return { encoding: 'utf-8', bom: 0 };
}
