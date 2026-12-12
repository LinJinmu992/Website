import { blogDate } from './blog-date.mjs';
import { adminApi as api, escapeHtml, initializeAdminSession, uploadImage, validateImageFile } from './admin-client';

const loginForm = document.querySelector<HTMLFormElement>('[data-login]');
const editorForm = document.querySelector<HTMLFormElement>('[data-editor]');
const postManager = document.querySelector<HTMLElement>('[data-post-manager]');
const postList = document.querySelector<HTMLElement>('[data-post-list]');
const managerStatus = document.querySelector<HTMLElement>('[data-manager-status]');
const refreshPostsButton = document.querySelector<HTMLButtonElement>('[data-refresh-posts]');
const newPostButton = document.querySelector<HTMLButtonElement>('[data-new-post]');
const submitPostButton = document.querySelector<HTMLButtonElement>('[data-submit-post]');
const cancelEditButton = document.querySelector<HTMLButtonElement>('[data-cancel-edit]');
const deletePostButton = document.querySelector<HTMLButtonElement>('[data-delete-post]');
const logoutButton = document.querySelector<HTMLButtonElement>('[data-logout]');
const loginStatus = document.querySelector<HTMLElement>('[data-login-status]');
const editorStatus = document.querySelector<HTMLElement>('[data-editor-status]');
const uploadStatus = document.querySelector<HTMLElement>('[data-upload-status]');
const imageInput = document.querySelector<HTMLInputElement>('[data-image]');
const mediaGrid = document.querySelector<HTMLElement>('[data-media-grid]');
const refreshMediaButton = document.querySelector<HTMLButtonElement>('[data-refresh-media]');
const bodyInput = document.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
const dateInput = document.querySelector<HTMLInputElement>('input[name="date"]');

let busy = false;
let loadVersion = 0;
let baseline = '';
let draftTimer: number | undefined;
const snapshot = () => editorForm ? JSON.stringify(Object.fromEntries(new FormData(editorForm))) : '';
const draftKey = () => 'linjinmu:draft:' + (editorForm?.querySelector<HTMLInputElement>('[name=originalSlug]')?.value || '');
const isDirty = () => editorForm && !editorForm.hidden && snapshot() !== baseline;

const clearDraft = () => {
	window.clearTimeout(draftTimer);
	try { sessionStorage.removeItem(draftKey()); } catch { /* Storage may be disabled. */ }
};

const saveDraft = () => {
	if (!isDirty()) return clearDraft();
	try {
		sessionStorage.setItem(draftKey(), snapshot());
	} catch {
		if (editorStatus) editorStatus.textContent = '浏览器无法暂存草稿，请在离开前保存。';
	}
};

const scheduleDraft = () => {
	window.clearTimeout(draftTimer);
	draftTimer = window.setTimeout(saveDraft, 350);
};

const setBusy = (value: boolean) => {
	busy = value;
	for (const control of [submitPostButton, cancelEditButton, deletePostButton, imageInput, logoutButton]) {
		if (control) control.disabled = value;
	}
};

editorForm?.addEventListener('input', scheduleDraft);
window.addEventListener('pagehide', () => {
	if (editorForm && !editorForm.hidden) saveDraft();
});
window.addEventListener('beforeunload', (event) => {
	if (!isDirty() && !busy) return;
	saveDraft();
	event.preventDefault();
});
logoutButton?.addEventListener('click', (event) => {
	if (isDirty() && !window.confirm('退出登录将丢弃未保存的修改，确定退出吗？')) {
		event.stopImmediatePropagation();
		return;
	}
	loadVersion++;
	if (editorForm && !editorForm.hidden) {
		clearDraft();
		resetEditor();
		editorForm.inert = true;
	}
});

const setAuthed = (authed: boolean) => {
	if (loginForm) loginForm.hidden = authed;
	if (postManager) postManager.hidden = !authed;
	if (editorForm) editorForm.hidden = true;
	if (logoutButton) logoutButton.hidden = !authed;
};

const insertAtCursor = (text: string) => {
	if (!bodyInput) return;
	const start = bodyInput.selectionStart;
	const end = bodyInput.selectionEnd;
	const before = bodyInput.value.slice(0, start);
	const after = bodyInput.value.slice(end);
	const prefix = before && !before.endsWith('\n') ? '\n\n' : '';
	const suffix = after && !after.startsWith('\n') ? '\n\n' : '';
	const insert = `${prefix}${text}${suffix}`;
	bodyInput.value = `${before}${insert}${after}`;
	bodyInput.dispatchEvent(new Event('input', { bubbles: true }));
	bodyInput.focus();
	bodyInput.setSelectionRange(start + insert.length, start + insert.length);
};

const markdownForImage = (item: { filename?: string; url: string }) => {
	const alt = item.filename?.replace(/\.[^.]+$/, '') || '图片';
	return `![${alt}](${item.url})`;
};

const setEditing = (slug = '') => {
	if (!editorForm) return;
	const originalSlug = editorForm.elements.namedItem('originalSlug') as HTMLInputElement | null;
	if (originalSlug) originalSlug.value = slug;
	if (submitPostButton) submitPostButton.textContent = slug ? '保存修改' : '发布文章';
	if (cancelEditButton) cancelEditButton.hidden = false;
	if (deletePostButton) deletePostButton.hidden = !slug;
};

const reading = document.querySelector<HTMLInputElement>('[name=readTime]');
const estimate = () => {
	const plain = (bodyInput?.value ?? '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
	const han = plain.match(/\p{Script=Han}/gu)?.length ?? 0;
	const words = plain.match(/[a-z0-9]+/gi)?.length ?? 0;
	return Math.max(1, Math.ceil(han / 350 + words / 220)) + ' 分钟';
};
const suggestTime = () => { if (reading) reading.placeholder = estimate() + '（自动）'; };
bodyInput?.addEventListener('input', suggestTime);

const showEditor = () => {
	if (postManager) postManager.hidden = true;
	if (!editorForm) return;
	editorForm.hidden = false;
	editorForm.inert = false;
	suggestTime();
	baseline = snapshot();
	try {
		const raw = sessionStorage.getItem(draftKey());
		if (!raw || raw === baseline) return;
		const draft = JSON.parse(raw);
		if (!window.confirm('本标签页有未保存的草稿。确定恢复？取消将丢弃这份草稿。')) return clearDraft();
		for (const name of ['title', 'slug', 'category', 'date', 'description', 'readTime', 'body']) {
			const field = editorForm.elements.namedItem(name);
			if (field && 'value' in field && typeof draft[name] === 'string') field.value = draft[name];
		}
	} catch {
		if (editorStatus) editorStatus.textContent = '无法读取草稿，请在离开前保存。';
	}
};

const showPostManager = () => {
	if (postManager) postManager.hidden = false;
	if (editorForm) editorForm.hidden = true;
};

const resetEditor = () => {
	editorForm?.reset();
	if (dateInput) dateInput.value = blogDate();
	setEditing('');
};

const gitSyncMessage = (gitSync?: { enabled?: boolean; synced?: boolean; changed?: boolean }) => {
	if (!gitSync?.enabled) return '';
	if (gitSync.synced) return gitSync.changed ? '已同步到 GitHub 私有仓库。' : 'GitHub 私有仓库已是最新。';
	return '文章已保存在 VPS，但 GitHub 同步失败；请检查网络后手动同步。';
};

const fillEditor = (post: {
	slug: string;
	title: string;
	date: string;
	description: string;
	readTime: string;
	category: string;
	body: string;
}) => {
	if (!editorForm) return;
	(editorForm.elements.namedItem('title') as HTMLInputElement).value = post.title ?? '';
	(editorForm.elements.namedItem('slug') as HTMLInputElement).value = post.slug ?? '';
	(editorForm.elements.namedItem('category') as HTMLSelectElement).value = post.category ?? '日常';
	(editorForm.elements.namedItem('date') as HTMLInputElement).value = post.date ?? blogDate();
	(editorForm.elements.namedItem('readTime') as HTMLInputElement).value = post.readTime ?? '';
	(editorForm.elements.namedItem('description') as HTMLInputElement).value = post.description ?? '';
	(editorForm.elements.namedItem('body') as HTMLTextAreaElement).value = post.body ?? '';
	setEditing(post.slug);
	showEditor();
	editorForm.scrollIntoView({ block: 'start', behavior: 'smooth' });
};

const search = document.querySelector<HTMLInputElement>('[data-search-post]');
const filterPosts = () => {
	const term = search?.value.trim().toLowerCase() ?? '';
	postList?.querySelectorAll<HTMLElement>('.post-admin-item').forEach((row) => {
		row.hidden = !row.textContent?.toLowerCase().includes(term) && !row.dataset.description?.includes(term);
	});
};
search?.addEventListener('input', filterPosts);
const renderPosts = (posts: Array<{
	slug: string;
	title: string;
	description?: string;
	date: string;
	category: string;
	url: string;
}>) => {
	if (!postList) return;
	if (!posts.length) {
		postList.innerHTML = '<p class="empty">还没有文章。</p>';
		return;
	}

	postList.innerHTML = posts.map((post, index) => `
		<article class="post-admin-item" data-description="${escapeHtml((post.description ?? '').toLowerCase())}">
			<div>
				<h3>${escapeHtml(post.title)}</h3>
				<div class="post-admin-meta">
					<span>${escapeHtml(post.category)}</span>
					<time>${escapeHtml(post.date)}</time>
					<code>${escapeHtml(post.slug)}</code>
				</div>
			</div>
			<div class="post-admin-actions">
				<a href="/posts/${encodeURIComponent(post.slug)}" target="_blank" rel="noreferrer">查看</a>
				<button class="ghost" type="button" data-edit-post="${index}">编辑</button>
			</div>
		</article>
	`).join('');

	filterPosts();
	postList.querySelectorAll<HTMLButtonElement>('[data-edit-post]').forEach((button) => {
		button.addEventListener('click', async () => {
			const post = posts[Number(button.dataset.editPost)];
			if (!post || !editorStatus) return;
			editorStatus.textContent = '正在载入文章…';
			try {
				const version = ++loadVersion;
				const data = await api(`/admin-api/posts/${encodeURIComponent(post.slug)}`);
				if (version !== loadVersion) return;
				fillEditor(data.post);
				editorStatus.textContent = `正在编辑：${data.post.title}`;
			} catch (error) {
				editorStatus.textContent = error instanceof Error ? error.message : '载入失败';
			}
		});
	});
};

const loadPosts = async () => {
	if (!postList) return;
	postList.innerHTML = '<p class="empty">正在加载文章…</p>';
	try {
		const data = await api('/admin-api/posts');
		renderPosts(data.posts ?? []);
	} catch (error) {
		postList.innerHTML = `<p class="empty">${escapeHtml(error instanceof Error ? error.message : '文章加载失败')}</p>`;
	}
};

const renderMedia = (items: Array<{ filename?: string; url: string; createdAt?: string }>) => {
	if (!mediaGrid) return;
	if (!items.length) {
		mediaGrid.innerHTML = '<p class="empty">还没有图片。</p>';
		return;
	}

	mediaGrid.innerHTML = items.map((item, index) => `
		<button class="media-item" type="button" data-media-index="${index}">
			<img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.filename || '图片')}" loading="lazy" />
			<span>${escapeHtml(item.filename || '未命名图片')}</span>
		</button>
	`).join('');

	mediaGrid.querySelectorAll<HTMLButtonElement>('[data-media-index]').forEach((button) => {
		button.addEventListener('click', () => {
			const item = items[Number(button.dataset.mediaIndex)];
			if (item) insertAtCursor(markdownForImage(item));
		});
	});
};

const loadMedia = async () => {
	if (!mediaGrid) return;
	mediaGrid.innerHTML = '<p class="empty">正在加载图库…</p>';
	try {
		const data = await api('/admin-api/media?collection=blog');
		renderMedia(data.items ?? []);
	} catch (error) {
		mediaGrid.innerHTML = `<p class="empty">${escapeHtml(error instanceof Error ? error.message : '图库加载失败')}</p>`;
	}
};

initializeAdminSession({
	loginForm,
	loginStatus,
	logoutButton,
	setAuthenticated: setAuthed,
	onAuthenticated: async (session) => {
		await Promise.all([loadPosts(), loadMedia()]);
		if (sync && git) {
			const status = await api('/admin-api/git/status').catch(() => null);
			sync.hidden = !status?.enabled;
			git.textContent = !status ? '同步状态未知' : !status.enabled ? '未启用 Git 同步' : status.configured ? 'Git 同步已配置' : 'Git 配置不完整';
		}
		if (session.authDisabled && editorStatus) {
			editorStatus.textContent = '当前是无密码模式，仅建议在本地或受保护网络中使用。';
		}
	},
});

refreshPostsButton?.addEventListener('click', loadPosts);
newPostButton?.addEventListener('click', () => {
	loadVersion++;
	resetEditor();
	if (editorStatus) editorStatus.textContent = '正在新建文章。';
	if (managerStatus) managerStatus.textContent = '';
	showEditor();
	editorForm?.scrollIntoView({ block: 'start', behavior: 'smooth' });
});
cancelEditButton?.addEventListener('click', () => {
	if (busy || (isDirty() && !window.confirm('丢弃未保存的修改并返回文章管理？'))) return;
	clearDraft();
	resetEditor();
	if (editorStatus) editorStatus.textContent = '';
	showPostManager();
});
deletePostButton?.addEventListener('click', async () => {
	if (busy || !editorForm || !editorStatus) return;
	const originalSlug = (editorForm.elements.namedItem('originalSlug') as HTMLInputElement | null)?.value;
	if (!originalSlug) return;
	const confirmed = window.confirm(`确定删除文章 ${originalSlug} 吗？删除后会移动到 server/trash/posts。`);
	if (!confirmed) return;
	setBusy(true);
	editorForm.inert = true;
	editorStatus.textContent = '正在删除并重新构建…';
	try {
		const result = await api(`/admin-api/posts/${encodeURIComponent(originalSlug)}`, {
			method: 'DELETE',
		});
		clearDraft();
		resetEditor();
		showPostManager();
		await loadPosts();
		if (managerStatus) managerStatus.textContent = `文章已删除。${gitSyncMessage(result.gitSync)}`;
	} catch (error) {
		editorStatus.textContent = error instanceof Error ? error.message : '删除失败';
	} finally {
		editorForm.inert = false;
		setBusy(false);
	}
});

const insertUpload = async (file?: File) => {
	if (busy || !file || !bodyInput) return;
	setBusy(true);
	if (uploadStatus) uploadStatus.textContent = '正在优化图片…';

	try {
		validateImageFile(file);
		const result = await uploadImage(file, 'blog', (percent) => {
			if (!uploadStatus) return;
			uploadStatus.textContent = percent < 100
				? `正在上传图片… ${percent}%`
				: '图片已上传，正在压缩并保存到 R2…';
		});
		insertAtCursor(markdownForImage(result.item ?? { filename: file.name, url: result.url }));
		await loadMedia();
		if (uploadStatus) uploadStatus.textContent = result.reused ? '这张图已在图库中，已复用并插入正文。' : '图片已上传到图库并插入正文。';
	} catch (error) {
		if (uploadStatus) uploadStatus.textContent = error instanceof Error ? error.message : '上传失败';
	} finally {
		if (imageInput) imageInput.value = '';
		setBusy(false);
	}
};
imageInput?.addEventListener('change', () => insertUpload(imageInput.files?.[0]));
bodyInput?.addEventListener('paste', (event) => {
	const file = event.clipboardData?.files[0];
	if (!file?.type.startsWith('image/')) return;
	event.preventDefault();
	void insertUpload(file);
});
bodyInput?.addEventListener('dragover', (event) => {
	if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
});
bodyInput?.addEventListener('drop', (event) => {
	if (!event.dataTransfer?.files.length) return;
	event.preventDefault();
	void insertUpload(event.dataTransfer.files[0]);
});

refreshMediaButton?.addEventListener('click', loadMedia);
editorForm?.addEventListener('submit', async (event) => {
	event.preventDefault();
	if (busy) return;
	setBusy(true);
	saveDraft();
	if (editorStatus) editorStatus.textContent = '正在发布并重新构建…';
	const submitted = snapshot();
	const form = JSON.parse(submitted);
	const originalSlug = String(form.originalSlug || '');
	if (originalSlug && form.slug !== originalSlug && !confirm('更改文章地址？旧地址将跳转到新地址。')) {
		setBusy(false);
		if (editorStatus) editorStatus.textContent = '尚未保存修改。';
		return;
	}
	const method = originalSlug ? 'PUT' : 'POST';
	const path = originalSlug ? `/admin-api/posts/${encodeURIComponent(originalSlug)}` : '/admin-api/posts';

	try {
		const result = await api(path, {
			method,
			body: JSON.stringify({ ...form, readTime: form.readTime?.trim() || estimate() }),
		});
		if (!result.slug) throw new Error('未收到保存确认，请先核对文章列表。');
		clearDraft();
		if (snapshot() !== submitted) {
			const slug = editorForm.elements.namedItem('slug') as HTMLInputElement;
			if (slug.value === form.slug) slug.value = result.slug;
			setEditing(result.slug);
			baseline = JSON.stringify({ ...form, originalSlug: result.slug, slug: result.slug });
			saveDraft();
			if (editorStatus) editorStatus.textContent = `已保存提交时的版本，后续修改请再次保存。${gitSyncMessage(result.gitSync)}`;
			void loadPosts();
			return;
		}
		resetEditor();
		showPostManager();
		await loadPosts();
		if (managerStatus) {
			const url = `/posts/${encodeURIComponent(result.slug)}`;
			managerStatus.innerHTML = `${originalSlug ? '修改成功' : '发布成功'}：<a href="${url}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a>。${gitSyncMessage(result.gitSync)}`;
		}
	} catch (error) {
		if (editorStatus) editorStatus.textContent = error instanceof Error ? error.message : '发布失败';
	} finally {
		setBusy(false);
	}
});

const sync = document.querySelector<HTMLButtonElement>('[data-sync]');
const git = document.querySelector<HTMLElement>('[data-git]');
sync?.addEventListener('click', async () => {
	if (!git) return;
	sync.disabled = true;
	git.textContent = '正在同步…';
	try { git.textContent = gitSyncMessage((await api('/admin-api/git/sync', { method: 'POST' })).gitSync); }
	catch { git.textContent = '同步失败，请稍后重试'; }
	finally { sync.disabled = false; }
});

const historyPanel = document.querySelector<HTMLElement>('[data-history]');
document.querySelector('[data-versions]')?.addEventListener('click', async () => {
	if (!historyPanel || !managerStatus) return;
	historyPanel.hidden = !historyPanel.hidden;
	if (historyPanel.hidden) return;
	historyPanel.textContent = '正在读取版本…';
	try {
		const { items } = await api('/admin-api/versions');
		historyPanel.textContent = items.length ? '' : '暂无历史版本';
		for (const item of items) {
			const entry = document.createElement('details');
			const summary = document.createElement('summary');
			summary.textContent = [item.title, item.slug, new Date(item.timestamp).toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong' })].join(' · ');
			const preview = document.createElement('pre');
			const restore = document.createElement('button');
			restore.textContent = '恢复此版本';
			const path = '/admin-api/versions/' + encodeURIComponent(item.id);
			entry.addEventListener('toggle', async () => {
				if (!entry.open) return;
				try { preview.textContent = (await api(path)).post.body; }
				catch { preview.textContent = '读取失败'; }
			});
			restore.addEventListener('click', async () => {
				if (!confirm('确认恢复并发布这份文章？')) return;
				restore.disabled = true;
				try {
					const send = (replace: boolean) => api(path, { method: 'POST', body: JSON.stringify({ replace }) });
					const result = await send(false).catch((error) => {
						if (error.message !== '已有同名文章') throw error;
						if (confirm('已有同名文章。保留当前版本后覆盖？')) return send(true);
					});
					if (!result) return;
					managerStatus.textContent = '已恢复。' + gitSyncMessage(result.gitSync);
					historyPanel.hidden = true;
					await loadPosts();
				} catch (error) {
					managerStatus.textContent = error instanceof Error ? error.message : '恢复失败';
				} finally { restore.disabled = false; }
			});
			entry.append(summary, preview, restore);
			historyPanel.append(entry);
		}
	} catch { historyPanel.textContent = '读取版本列表失败'; }
});
