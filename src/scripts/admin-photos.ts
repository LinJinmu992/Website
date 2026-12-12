import { blogTimeZone } from './blog-date.mjs';
import { adminApi as api, escapeHtml, initializeAdminSession, uploadImage, validateImageFile } from './admin-client';

const loginForm = document.querySelector<HTMLFormElement>('[data-login]');
const loginStatus = document.querySelector<HTMLElement>('[data-login-status]');
const logoutButton = document.querySelector<HTMLButtonElement>('[data-logout]');
const photoManager = document.querySelector<HTMLElement>('[data-photo-manager]');
const photoGrid = document.querySelector<HTMLElement>('[data-photo-grid]');
const photoImageInput = document.querySelector<HTMLInputElement>('[data-photo-image]');
const photoUploadStatus = document.querySelector<HTMLElement>('[data-photo-upload-status]');
const refreshPhotosButton = document.querySelector<HTMLButtonElement>('[data-refresh-photos]');

const setAuthed = (authed: boolean) => {
	if (loginForm) loginForm.hidden = authed;
	if (photoManager) photoManager.hidden = !authed;
	if (logoutButton) logoutButton.hidden = !authed;
};

const retry = document.querySelector<HTMLButtonElement>('[data-retry]')!;
const publish = document.querySelector<HTMLButtonElement>('[data-publish]')!;
let pending: string[] = [];
let failed: File[] = [];
const report = (text: string) => { if (photoUploadStatus) photoUploadStatus.textContent = text; };
const change = (action: string, ids: string[], fields = {}) => api('/admin-api/photos', {
	method: 'POST', body: JSON.stringify({ ...fields, action, ids }),
});

const renderPhotos = (items: Array<{
	id: string;
	references?: number;
	photo?: { pending?: boolean; removed?: boolean; title?: string; description?: string; takenOn?: string };
	filename?: string;
	url: string;
	thumbnailUrl?: string;
	createdAt?: string;
}>) => {
	if (!photoGrid) return;
	pending = items.filter((item) => item.photo?.pending).map((item) => item.id);
	publish.hidden = !pending.length;
	if (!items.length) {
		photoGrid.innerHTML = '<p class="empty">还没有摄影作品。</p>';
		return;
	}

	photoGrid.innerHTML = items.map((item) => {
		const filename = escapeHtml(item.filename || '未命名照片');
		const url = escapeHtml(item.url);
		const previewUrl = escapeHtml(item.thumbnailUrl || item.url);
		const date = item.createdAt ? new Date(item.createdAt).toLocaleDateString('zh-CN', { timeZone: blogTimeZone }) : '';
		const info = item.photo ?? {};
		return `<article class="photo-item"><a href="${url}" target="_blank" rel="noreferrer">
			<img src="${previewUrl}" alt="${filename}" loading="lazy" decoding="async" />
			<span>${filename}</span>
			${date ? `<time>${escapeHtml(date)}</time>` : ''}
		</a>
		<span>${info.removed ? '已移除' : info.pending ? '待发布' : '已入库'} · 引用 ${Number(item.references ?? 0)}</span>
		<details><summary>作品信息</summary><form>
			<label>标题<input name="title" maxlength="120" value="${escapeHtml(info.title ?? '')}"></label>
			<label>描述<input name="description" maxlength="1000" value="${escapeHtml(info.description ?? '')}"></label>
			<label>拍摄日期<input name="takenOn" type="date" value="${escapeHtml(info.takenOn ?? '')}"></label>
			<button type="submit">保存</button>
		</form></details>
		<button type="button" class="ghost">${info.removed ? '恢复展示' : '移出图库'}</button>
		</article>`;
	}).join('');
	photoGrid.querySelectorAll<HTMLElement>('.photo-item').forEach((row, index) => {
		const item = items[index];
		const form = row.querySelector('form')!;
		const update = async (action: string) => {
			row.inert = true;
			try {
				await change(action, [item.id], action === 'edit' ? Object.fromEntries(new FormData(form)) : {});
				report('作品信息已更新。');
				await loadPhotos();
			} catch (error) { report(error instanceof Error ? error.message : '更新失败'); }
			finally { row.inert = false; }
		};
		form.onsubmit = (event) => { event.preventDefault(); void update('edit'); };
		row.querySelector<HTMLButtonElement>('button.ghost')!.onclick = () => {
			if (item.photo?.removed) void update('restore');
			else if (confirm('从摄影页移除？原图和文章引用会保留。')) void update('remove');
		};
	});
};

const loadPhotos = async () => {
	if (!photoGrid) return;
	photoGrid.innerHTML = '<p class="empty">正在加载摄影图库…</p>';
	try {
		const data = await api('/admin-api/media?collection=photos');
		renderPhotos(data.items ?? []);
	} catch (error) {
		photoGrid.innerHTML = `<p class="empty">${escapeHtml(error instanceof Error ? error.message : '摄影图库加载失败')}</p>`;
	}
};

initializeAdminSession({
	loginForm,
	loginStatus,
	logoutButton,
	setAuthenticated: setAuthed,
	onAuthenticated: loadPhotos,
});

refreshPhotosButton?.addEventListener('click', loadPhotos);

const runQueue = async (files: File[], ids: string[] = []) => {
	if (!photoImageInput || !photoGrid || photoImageInput.disabled) return;
	photoImageInput.disabled = publish.disabled = retry.disabled = photoGrid.inert = true;
	if (refreshPhotosButton) refreshPhotosButton.disabled = true;
	if (logoutButton) logoutButton.disabled = true;
	if (files.length) failed = [];
	const errors: string[] = [];
	try {
		for (const [index, file] of files.entries()) {
			const prefix = `${index + 1}/${files.length} · ${file.name}`;
			report(prefix + ' · 正在优化');
			try {
				validateImageFile(file);
				const result = await uploadImage(file, 'photos', (percent) => report(prefix + ' · ' + percent + '%'));
				if (result.item.photo?.removed) errors.push(file.name + ' 已移除，请在图库恢复');
				else if (result.item.photo?.pending) ids.push(result.item.id);
			} catch (error) {
				failed.push(file);
				errors.push(file.name + ' · ' + (error instanceof Error ? error.message : '失败'));
			}
		}
		if (ids.length) {
			report('正在统一发布…');
			await change('publish', ids);
		}
		report(errors.length ? errors.join('；') : '处理完成，重复照片已复用。');
	} catch (error) {
		report('发布失败，已上传的照片仍可重新发布。' + (error instanceof Error ? error.message : ''));
	} finally {
		await loadPhotos();
		photoImageInput.value = '';
		retry.hidden = !failed.length;
		photoImageInput.disabled = publish.disabled = retry.disabled = photoGrid.inert = false;
		if (refreshPhotosButton) refreshPhotosButton.disabled = false;
		if (logoutButton) logoutButton.disabled = false;
	}
};
photoImageInput?.addEventListener('change', () => void runQueue(Array.from(photoImageInput.files ?? [])));
retry.onclick = () => void runQueue(failed);
publish.onclick = () => void runQueue([], [...pending]);
