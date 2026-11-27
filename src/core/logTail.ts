// Follows a log file that another process (the Unreal Editor) keeps appending to.
import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { detectEncoding } from './log';
import { LineSplitter } from './output';

export interface TailEvent {
	lines: string[];
	/** The file was (re)started from the beginning or replaced; forget everything shown so far. */
	reset: boolean;
	/** On the first read: older lines were left out because the file is large. */
	skipped: boolean;
}

export interface TailOptions {
	intervalMs?: number;
	/** How much of an existing file to show when the tail starts. */
	initialBytes?: number;
	/** Upper bound for one read, so a huge burst is delivered in pieces. */
	chunkBytes?: number;
}

/**
 * Polls the file size instead of relying on change notifications: the editor keeps its log open and buffered,
 * and notifications for such files arrive late or not at all on Windows.
 */
export class LogTail {
	private timer: NodeJS.Timeout | undefined;
	private offset = 0;
	private identity = '';
	private started = false;
	private busy = false;
	private stopped = false;
	private decoder = new TextDecoder('utf-8');
	private unit = 1;
	private splitter = new LineSplitter();

	constructor(
		readonly file: string,
		private readonly onEvent: (event: TailEvent) => void,
		private readonly options: TailOptions = {},
	) {}

	start(): void {
		this.stopped = false;
		void this.poll();
		this.timer = setInterval(() => void this.poll(), this.options.intervalMs ?? 400);
	}

	stop(): void {
		this.stopped = true;
		clearInterval(this.timer);
		this.timer = undefined;
	}

	/** Reads whatever is new. Public so tests can drive it without waiting for the timer. */
	async poll(): Promise<void> {
		if (this.busy || this.stopped) {
			return;
		}
		this.busy = true;
		try {
			await this.read();
		} catch {
			// The file is missing or locked right now; try again on the next tick.
		} finally {
			this.busy = false;
		}
	}

	private async read(): Promise<void> {
		let stat;
		try {
			stat = await fs.stat(this.file);
		} catch {
			if (this.started) {
				// The log was deleted or rotated away; start over when it comes back.
				this.started = false;
				this.identity = '';
			}
			return;
		}

		// A new file under the same name (the editor rotates the old log to a backup on startup) or a truncated one.
		const identity = `${stat.ino}:${stat.birthtimeMs}`;
		const replaced = this.started && (identity !== this.identity || stat.size < this.offset);
		if (!this.started || replaced) {
			const handle = await fs.open(this.file, 'r');
			try {
				const head = Buffer.alloc(4);
				const { bytesRead } = await handle.read(head, 0, 4, 0);
				const detected = detectEncoding(head.subarray(0, bytesRead));
				this.decoder = new TextDecoder(detected.encoding);
				this.unit = detected.encoding === 'utf-16le' ? 2 : 1;
				this.splitter = new LineSplitter();
				this.identity = identity;

				const initial = this.options.initialBytes ?? 4 * 1024 * 1024;
				let skipped = false;
				this.offset = detected.bom;
				if (!this.started && stat.size - detected.bom > initial) {
					// Show only the end of a large existing log, starting at a line boundary.
					this.offset = stat.size - initial;
					this.offset -= (this.offset - detected.bom) % this.unit;
					skipped = true;
				}
				this.started = true;
				this.onEvent({ lines: [], reset: true, skipped });
				// A read that starts mid-file begins inside a line; that fragment is dropped.
				await this.readRange(handle, stat.size, skipped);
			} finally {
				await handle.close();
			}
			return;
		}

		if (stat.size > this.offset) {
			const handle = await fs.open(this.file, 'r');
			try {
				await this.readRange(handle, stat.size, false);
			} finally {
				await handle.close();
			}
		}
	}

	private async readRange(handle: FileHandle, end: number, dropFirstLine: boolean): Promise<void> {
		const chunk = this.options.chunkBytes ?? 2 * 1024 * 1024;
		let drop = dropFirstLine;
		while (this.offset < end && !this.stopped) {
			let length = Math.min(chunk, end - this.offset);
			length -= length % this.unit;
			if (length <= 0) {
				break;
			}
			const buffer = Buffer.alloc(length);
			const { bytesRead } = await handle.read(buffer, 0, length, this.offset);
			if (bytesRead <= 0) {
				break;
			}
			this.offset += bytesRead;
			let lines = this.splitter.push(this.decoder.decode(buffer.subarray(0, bytesRead), { stream: true }));
			if (drop && lines.length > 0) {
				// The read started in the middle of a line; that fragment is not worth showing.
				lines = lines.slice(1);
				drop = false;
			}
			if (lines.length > 0) {
				this.onEvent({ lines, reset: false, skipped: false });
			}
		}
	}
}
