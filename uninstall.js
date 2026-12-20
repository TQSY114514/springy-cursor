// `scripts.vscode:uninstall` hook: VS Code runs this after the extension is
// removed, outside the extension host, so there is no `vscode` module here.
// Without it, uninstalling would leave workbench.html patched: the trail would
// keep running with no extension alive to turn it off.

const patching = require('./patching');

function resolveAppRoots() {
	if (process.env.SPRINGY_APP_ROOT) return [process.env.SPRINGY_APP_ROOT];
	const detected = patching.appRootFromExecPath(process.execPath);
	if (detected) return [detected];
	const recorded = patching.loadRecordedAppRoot();
	return recorded ? [recorded] : [];
}

function main() {
	const roots = resolveAppRoots();
	for (const appRoot of roots) {
		if (!appRoot) continue;
		const res = patching.unpatch(appRoot);
		if (res === 'removed' || res === 'unchanged') {
			patching.removePristine(appRoot);
			patching.forgetAppRoot(appRoot);
		}
	}
}

try {
	main();
} catch (error) {
	console.error(`[springy-cursor] uninstall cleanup failed: ${error.message}`);
}
