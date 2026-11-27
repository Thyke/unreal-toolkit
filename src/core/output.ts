// Understanding one line of UnrealBuildTool / compiler output.

export type Severity = 'error' | 'warning' | 'info';

export interface ParsedDiagnostic {
	kind: 'diagnostic';
	file?: string;
	line?: number;
	column?: number;
	severity: Severity;
	code?: string;
	message: string;
}

export interface ParsedProgress {
	kind: 'progress';
	current: number;
	total: number;
	text: string;
}

export type ParsedLine = ParsedDiagnostic | ParsedProgress;

// G:\Proj\Source\Foo.cpp(12,5): error C2065: 'x': undeclared identifier        (MSVC, clang-cl, UHT "Error:")
const MSVC = /^\s*(?:\[\d+\/\d+\]\s*)?((?:[A-Za-z]:)?[^:*?"<>|]+?)\((\d+)(?:,(\d+))?(?:,\d+,\d+)?\)\s*:\s*(fatal error|error|warning|note)\s*([A-Za-z]+\d+)?\s*:\s*(.*)$/i;
// /home/me/Proj/Source/Foo.cpp:12:5: error: use of undeclared identifier 'x'  (clang, gcc)
const CLANG = /^\s*((?:[A-Za-z]:)?[^:*?"<>|]+?):(\d+):(\d+):\s*(fatal error|error|warning|note):\s*(.*)$/i;
// Foo.cpp.obj : error LNK2019: unresolved external symbol …                   (linker and other tool errors)
const TOOL = /^\s*(?:(.+?)\s+:\s+)?(fatal error|error|warning)\s+([A-Za-z]+\d+)\s*:\s*(.*)$/i;
// ERROR: Unable to find target 'Foo'                                          (UnrealBuildTool itself)
const UBT = /^\s*(?:UnrealBuildTool\s*:\s*)?(ERROR|WARNING):\s*(.*)$/;
// LogBlueprint: Error: [AssetLog] …   /   [2026.11.27-05.30.12:345][  0]LogCook: Warning: …   (editor and cooker output)
const UELOG = /^(?:\S+: )?(?:\[[\d.:-]+\]\[\s*\d+\])?(Log\w+): (Error|Warning): (.*)$/;
// LogCook: Display: Cooked packages 120 Packages Remain 459 Total 579
const COOK = /Cooked packages (\d+) Packages Remain (\d+) Total (\d+)/;
// [12/345] Compile [x64] Foo.cpp
const PROGRESS = /^\s*\[(\d+)\/(\d+)\]\s*(.*)$/;
// @progress 'Generating code...' 67%                                          (-Progress, used by project file generation)
const PERCENT = /^@progress\s+(?:push\s+\d+%|pop|'([^']*)'\s+(\d+)%)/;

function severityOf(word: string): Severity {
	const w = word.toLowerCase();
	return w === 'warning' ? 'warning' : w === 'note' ? 'info' : 'error';
}

export function parseBuildLine(line: string): ParsedLine | undefined {
	let m = MSVC.exec(line);
	if (m) {
		return {
			kind: 'diagnostic',
			file: m[1].trim(),
			line: Number(m[2]),
			column: m[3] ? Number(m[3]) : undefined,
			severity: severityOf(m[4]),
			code: m[5] || undefined,
			message: m[6].trim(),
		};
	}
	m = CLANG.exec(line);
	if (m) {
		return { kind: 'diagnostic', file: m[1].trim(), line: Number(m[2]), column: Number(m[3]), severity: severityOf(m[4]), message: m[5].trim() };
	}
	m = TOOL.exec(line);
	if (m) {
		return { kind: 'diagnostic', severity: severityOf(m[2]), code: m[3], message: m[1] ? `${m[4].trim()} (${m[1].trim()})` : m[4].trim() };
	}
	m = UELOG.exec(line);
	if (m) {
		return { kind: 'diagnostic', severity: m[2] === 'Warning' ? 'warning' : 'error', message: `${m[1]}: ${m[3].trim()}` };
	}
	m = COOK.exec(line);
	if (m) {
		return { kind: 'progress', current: Number(m[1]), total: Number(m[3]), text: `Cooking — ${m[2]} packages remain` };
	}
	m = UBT.exec(line);
	if (m) {
		return { kind: 'diagnostic', severity: m[1] === 'WARNING' ? 'warning' : 'error', message: m[2].trim() };
	}
	m = PROGRESS.exec(line);
	if (m) {
		return { kind: 'progress', current: Number(m[1]), total: Number(m[2]), text: m[3].trim() };
	}
	m = PERCENT.exec(line);
	if (m && m[2] !== undefined) {
		return { kind: 'progress', current: Number(m[2]), total: 100, text: m[1] ?? '' };
	}
	return undefined;
}

/** Splits a stream of chunks into whole lines. */
export class LineSplitter {
	private rest = '';

	push(chunk: string): string[] {
		const parts = (this.rest + chunk).split(/\r?\n/);
		this.rest = parts.pop() ?? '';
		return parts;
	}

	flush(): string[] {
		const rest = this.rest;
		this.rest = '';
		return rest ? [rest] : [];
	}
}
