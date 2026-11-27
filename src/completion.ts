// Completion of specifiers inside UCLASS(…), UPROPERTY(…), UFUNCTION(…) and friends.
import * as vscode from 'vscode';
import { SPECIFIERS, specifierContext, specifierSnippet } from './core/specifiers';

class SpecifierCompletion implements vscode.CompletionItemProvider {
	provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] | undefined {
		// A specifier list rarely spans more than a few lines; looking back 40 keeps this cheap on every keystroke.
		const start = new vscode.Position(Math.max(position.line - 40, 0), 0);
		const context = specifierContext(document.getText(new vscode.Range(start, position)));
		if (!context) {
			return undefined;
		}
		const used = new Set(context.used.map((u) => u.toLowerCase()));
		const list = SPECIFIERS[context.macro][context.meta ? 'meta' : 'main'];
		return list
			.filter((specifier) => !used.has(specifier.name.toLowerCase()))
			.map((specifier, index) => {
				const item = new vscode.CompletionItem(specifier.name, specifier.value && specifier.value !== 'none' ? vscode.CompletionItemKind.Property : vscode.CompletionItemKind.Keyword);
				item.detail = `${context.macro}${context.meta ? ' meta' : ''} specifier`;
				item.documentation = specifier.doc;
				item.insertText = new vscode.SnippetString(specifierSnippet(specifier));
				// Keep the curated order (most used first) instead of alphabetical.
				item.sortText = String(index).padStart(3, '0');
				return item;
			});
	}
}

export function registerCompletion(): vscode.Disposable {
	return vscode.languages.registerCompletionItemProvider([{ language: 'cpp' }, { language: 'c' }], new SpecifierCompletion(), '(', ',', ' ');
}
