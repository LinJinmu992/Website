export {};
const timeline = document.querySelector<HTMLElement>('.photo-timeline');

if (timeline && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
	const items = Array.from(timeline.querySelectorAll<HTMLElement>('.timeline-item'));
	const timelineHeight = Math.max(timeline.scrollHeight, 1);
	const drawDuration = Math.min(4000, Math.max(1200, timelineHeight * 1.2));
	const startDelay = 920;

	timeline.style.setProperty('--timeline-duration', `${drawDuration}ms`);
	timeline.style.setProperty('--timeline-start-delay', `${startDelay}ms`);
	items.forEach((item) => {
		const dot = item.querySelector<HTMLElement>('.timeline-dot');
		const dotCenter = item.offsetTop + (dot?.offsetTop ?? 0) + (dot?.offsetHeight ?? 0) / 2;
		const progress = Math.min(1, Math.max(0, dotCenter / timelineHeight));
		item.style.setProperty('--node-delay', `${startDelay + drawDuration * progress}ms`);
	});

	timeline.classList.add('is-animating');
}
