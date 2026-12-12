const panel = document.querySelector<HTMLDetailsElement>('[data-preview]');
const output = panel?.querySelector<HTMLElement>('.markdown-preview');
const body = document.querySelector<HTMLTextAreaElement>('textarea[name=body]');
if (panel && output && body) {
	let timer: number;
	const render = async () => {
		if (!panel.open) return;
		try {
			const { default: MarkdownIt } = await import('markdown-it');
			const renderer = new MarkdownIt({ html: false });
			output.innerHTML = renderer.render(body.value);
			output.querySelectorAll('a').forEach((link) => {
				link.target = '_blank';
				link.rel = 'noopener noreferrer';
			});
		} catch {
			output.textContent = '预览加载失败，请重新展开。';
		}
	};
	panel.addEventListener('toggle', render);
	body.addEventListener('input', () => {
		window.clearTimeout(timer);
		if (panel.open) timer = window.setTimeout(render, 180);
	});
	body.form?.addEventListener('reset', () => { panel.open = false; output.replaceChildren(); });
}
