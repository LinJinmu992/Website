import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

export function createAuth({ username, passwordHash, sessionSecret, authDisabled }) {
	const parseCookies = (req) => Object.fromEntries(
		(req.headers.cookie ?? '')
			.split(';')
			.map((part) => part.trim())
			.filter(Boolean)
			.map((part) => {
				const index = part.indexOf('=');
				return [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
			}),
	);

	const sign = (value) => createHmac('sha256', sessionSecret).update(value).digest('base64url');

	const createSession = (user) => {
		const payload = Buffer.from(JSON.stringify({
			user,
			exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
			nonce: randomBytes(12).toString('base64url'),
		})).toString('base64url');

		return `${payload}.${sign(payload)}`;
	};

	const verifySession = (token) => {
		if (!sessionSecret || !token || !token.includes('.')) return false;
		const [payload, signature] = token.split('.');
		if (sign(payload) !== signature) return false;

		try {
			const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
			return data.user === username && data.exp > Date.now();
		} catch {
			return false;
		}
	};

	const isAuthed = (req) => verifySession(parseCookies(req).blog_admin);
	const isAllowed = (req) => authDisabled || isAuthed(req);

	const verifyPassword = async (password) => {
		if (!username || !passwordHash || !sessionSecret) return false;
		const [scheme, n, r, p, salt, expected] = passwordHash.split('$');
		if (scheme !== 'scrypt') return false;

		const params = {
			N: Number(n),
			r: Number(r),
			p: Number(p),
			maxmem: 128 * 1024 * 1024,
		};
		const actual = await scryptAsync(password, Buffer.from(salt, 'base64url'), 64, params);
		const expectedBuffer = Buffer.from(expected, 'base64url');
		return actual.length === expectedBuffer.length && timingSafeEqual(actual, expectedBuffer);
	};

	return { isAllowed, verifyPassword, createSession };
}
