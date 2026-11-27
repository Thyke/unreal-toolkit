// Triggering a Live Coding compile from outside the editor (Windows only).
//
// There is no command-line or network entry point for it. What exists is the shortcut: the Live Coding console
// (LiveCodingConsole.exe) polls the keyboard with GetAsyncKeyState and starts a compile when Ctrl+Alt+F11 goes
// down, whichever window has the focus. So the trigger is to press that chord for the user.

export const LIVE_CODING_CONSOLE = 'LiveCodingConsole.exe';

/** Whether `tasklist /FO CSV /NH` output lists the given image. The "no tasks" message is localised; a CSV row is not. */
export function isImageListed(tasklistCsv: string, image: string): boolean {
	const wanted = `"${image.toLowerCase()}"`;
	return tasklistCsv.split(/\r?\n/).some((line) => line.trim().toLowerCase().startsWith(wanted));
}

export const TASKLIST_ARGS = ['/FI', `IMAGENAME eq ${LIVE_CODING_CONSOLE}`, '/FO', 'CSV', '/NH'];

const VK_CONTROL = 0x11;
const VK_MENU = 0x12; // Alt
const VK_F11 = 0x7a;

/**
 * PowerShell that holds Ctrl+Alt+F11 for a moment and releases it. The keys are held long enough for a poll of
 * the keyboard state to see them, and always released, in reverse order.
 */
export function chordScript(holdMs = 250): string {
	const press = (vk: number, up: boolean): string => `[UeToolkit.Keys]::keybd_event(${vk}, 0, ${up ? 2 : 0}, [UIntPtr]::Zero)`;
	return [
		`Add-Type -Namespace UeToolkit -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo);'`,
		'try {',
		`  ${press(VK_CONTROL, false)}; ${press(VK_MENU, false)}; ${press(VK_F11, false)}`,
		`  Start-Sleep -Milliseconds ${holdMs}`,
		'} finally {',
		`  ${press(VK_F11, true)}; ${press(VK_MENU, true)}; ${press(VK_CONTROL, true)}`,
		'}',
	].join('\n');
}
