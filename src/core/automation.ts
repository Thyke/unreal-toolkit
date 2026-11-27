// Unreal automation tests through the command-line editor: listing them, running them, reading the results.
import { HEADLESS_ARGS } from './editorCmd';
import { parseJsonLenient } from './util';

// -- command lines ----------------------------------------------------------------------------------------------------

export function listArgs(uproject: string, extra: string[] = []): string[] {
	return [uproject, '-ExecCmds=Automation List;Quit', ...HEADLESS_ARGS, ...extra];
}

/** `^Name$` matches one test exactly; without the anchors the engine does a substring match. */
export function exactFilter(testName: string): string {
	return `^${testName}$`;
}

/** Matches every test below a path, e.g. everything under "Project.Inventory". */
export function prefixFilter(pathPrefix: string): string {
	return `StartsWith:${pathPrefix}`;
}

export function runArgs(uproject: string, filters: string[], reportDir: string, extra: string[] = []): string[] {
	return [
		uproject,
		`-ExecCmds=Automation RunTests ${filters.join('+')};Quit`,
		`-ReportExportPath=${reportDir}`,
		// Makes the editor exit even when the Quit command is never reached.
		'-testexit=Automation Test Queue Empty',
		...HEADLESS_ARGS,
		...extra,
	];
}

/**
 * Splits filters into groups whose command line stays below `limit` characters, so a very large selection is
 * run as several editor sessions instead of failing on the operating system's command-line limit.
 */
export function chunkFilters(filters: string[], limit = 20_000): string[][] {
	const chunks: string[][] = [];
	let current: string[] = [];
	let length = 0;
	for (const filter of filters) {
		if (current.length > 0 && length + filter.length + 1 > limit) {
			chunks.push(current);
			current = [];
			length = 0;
		}
		current.push(filter);
		length += filter.length + 1;
	}
	if (current.length > 0) {
		chunks.push(current);
	}
	return chunks;
}

// -- output -----------------------------------------------------------------------------------------------------------

// LogAutomationCommandLine: Display: 	'Project.Inventory.AddItem'
const LISTED = /LogAutomationCommandLine: (?:Display: )?\s*'(.+)'\s*$/;
const FOUND = /LogAutomationCommandLine: (?:Display: )?Found (\d+) Automation Tests/i;
// LogAutomationController: Display: Test Started. Name={AddItem} Path={Project.Inventory.AddItem}
const STARTED = /Test Started\. Name=\{(.*?)\} Path=\{(.*)\}\s*$/;
// LogAutomationController: Display: Test Completed. Result={Success} Name={AddItem} Path={Project.Inventory.AddItem}
const COMPLETED = /Test Completed\. Result=\{(\w+)\} Name=\{(.*?)\} Path=\{(.*)\}\s*$/;

/** The test name on one line of `Automation List` output, if the line is one. */
export function parseListLine(line: string): string | undefined {
	return LISTED.exec(line)?.[1];
}

/** The count the engine announces before listing, to check that nothing was missed. */
export function parseFoundCount(line: string): number | undefined {
	const m = FOUND.exec(line);
	return m ? Number(m[1]) : undefined;
}

export type TestState = 'passed' | 'failed' | 'skipped';

export type RunEvent = { kind: 'started'; path: string } | { kind: 'completed'; path: string; state: TestState };

function stateOf(result: string): TestState {
	const r = result.toLowerCase();
	if (r === 'success' || r === 'passed') {
		return 'passed';
	}
	return r === 'skipped' || r === 'notrun' || r === 'notenoughparticipants' ? 'skipped' : 'failed';
}

export function parseRunLine(line: string): RunEvent | undefined {
	let m = COMPLETED.exec(line);
	if (m) {
		return { kind: 'completed', path: m[3], state: stateOf(m[1]) };
	}
	m = STARTED.exec(line);
	return m ? { kind: 'started', path: m[2] } : undefined;
}

// -- report -----------------------------------------------------------------------------------------------------------

export interface TestMessage {
	type: 'error' | 'warning' | 'info';
	message: string;
	file?: string;
	line?: number;
}

export interface TestResult {
	path: string;
	name: string;
	state: TestState;
	durationMs: number;
	messages: TestMessage[];
}

interface ReportEntry {
	event?: { type?: string; message?: string };
	filename?: string;
	lineNumber?: number;
}

interface ReportTest {
	testDisplayName?: string;
	fullTestPath?: string;
	state?: string;
	duration?: number;
	entries?: ReportEntry[];
}

/** Reads the index.json the editor writes to -ReportExportPath. */
export function parseReport(json: string): TestResult[] {
	const report = parseJsonLenient(json) as { tests?: ReportTest[] };
	return (report.tests ?? [])
		.filter((t) => typeof t.fullTestPath === 'string')
		.map((t) => ({
			path: t.fullTestPath as string,
			name: t.testDisplayName ?? (t.fullTestPath as string),
			state: stateOf(t.state ?? 'Fail'),
			durationMs: Math.round((t.duration ?? 0) * 1000),
			messages: (t.entries ?? [])
				.filter((e) => e.event?.message)
				.map((e) => {
					const type = (e.event?.type ?? '').toLowerCase();
					return {
						type: type === 'error' ? ('error' as const) : type === 'warning' ? ('warning' as const) : ('info' as const),
						message: e.event?.message as string,
						file: e.filename || undefined,
						line: e.lineNumber && e.lineNumber > 0 ? e.lineNumber : undefined,
					};
				}),
		}));
}

// -- tree -------------------------------------------------------------------------------------------------------------

export interface TestNode {
	/** Full path up to and including this node; for a leaf it is the test name. */
	path: string;
	label: string;
	/** True when a test of exactly this name exists (a node can be a test and a parent at once). */
	isTest: boolean;
	children: TestNode[];
}

/** Groups dotted test names into a tree, the way the editor's Session Frontend shows them. */
export function buildTree(names: string[]): TestNode[] {
	const root: TestNode = { path: '', label: '', isTest: false, children: [] };
	const index = new Map<string, TestNode>([['', root]]);
	for (const name of [...new Set(names)].sort((a, b) => a.localeCompare(b))) {
		const parts = name.split('.');
		let parent = root;
		let prefix = '';
		for (let i = 0; i < parts.length; i++) {
			prefix = i === 0 ? parts[0] : `${prefix}.${parts[i]}`;
			let node = index.get(prefix);
			if (!node) {
				node = { path: prefix, label: parts[i], isTest: false, children: [] };
				index.set(prefix, node);
				parent.children.push(node);
			}
			parent = node;
		}
		parent.isTest = true;
	}
	return root.children;
}
