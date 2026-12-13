export {};
const dialog = document.querySelector<HTMLDialogElement>('dialog[data-photo-lightbox]');
const viewer = dialog?.querySelector<HTMLImageElement>('[data-lightbox-image]');
const caption = dialog?.querySelector<HTMLElement>('[data-lightbox-caption]');

if (dialog && viewer && caption && typeof dialog.showModal === 'function') {
	const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
	const bindLightbox = (link: HTMLAnchorElement, image: HTMLImageElement) => {
		link.setAttribute('aria-haspopup', 'dialog');
		link.addEventListener('click', (event) => {
			if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			if (dialog.open) return;
			const label = link.dataset.photoName || image.closest('figure')?.querySelector('figcaption')?.textContent?.trim()
				|| image.alt || image.title;
			viewer.src = link.dataset.photoUrl || link.href;
			viewer.alt = image.alt || label;
			caption.textContent = label;
			dialog.showModal();
			document.documentElement.classList.add('lightbox-open');
		});
	};

	const prepareArticle = (prose: Element) => {
		for (const image of prose.querySelectorAll('img')) {
			if (!image.src || image.closest('button, [role="button"], a[download]')) continue;
			let link = image.closest('a');
			if (link) {
				// Respect linked illustrations that navigate to a different page.
				if (link.href !== image.src && !/\.(avif|gif|jpe?g|png|svg|webp)$/i.test(link.pathname)) continue;
				if (link.textContent?.trim() || link.querySelectorAll('img').length !== 1) continue;
			} else {
				const target = image.closest('picture') ?? image;
				link = document.createElement('a');
				link.href = image.src;
				target.replaceWith(link);
				link.append(target);
			}
			link.dataset.photoOpen = '';
			link.setAttribute('aria-label', '查看大图' + (image.alt ? '：' + image.alt : ''));
			bindLightbox(link, image);
		}
	};

	for (const link of document.querySelectorAll<HTMLAnchorElement>('.photo-card a[data-photo-open]')) {
		const image = link.querySelector('img');
		if (image) bindLightbox(link, image);
	}
	document.querySelectorAll('.post > .prose, .preview-prose').forEach(prepareArticle);
	document.addEventListener('preview-loaded', (event) => {
		if (event.target instanceof Element && event.target.matches('.preview-prose')) prepareArticle(event.target);
	});

	const close = () => {
		if (!dialog.open || dialog.classList.contains('is-closing')) return;
		if (reducedMotion.matches) return dialog.close();
		dialog.classList.add('is-closing');
		window.setTimeout(() => dialog.close(), 220);
	};
	dialog.querySelector('[data-lightbox-close]')?.addEventListener('click', close);
	dialog.addEventListener('click', (event) => {
		if (event.target === dialog || event.target === viewer.parentElement) close();
	});
	dialog.addEventListener('cancel', (event) => {
		event.preventDefault();
		close();
	});
	dialog.addEventListener('close', () => {
		if (dialog.open) return;
		dialog.classList.remove('is-closing');
		document.documentElement.classList.remove('lightbox-open');
		viewer.removeAttribute('src');
	});
}
