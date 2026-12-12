import { createRemoteJWKSet, jwtVerify } from 'jose';

export function createAccessVerifier(env, testKeys) {
	const issuer = env.CF_ACCESS_ISSUER;
	const audience = env.CF_ACCESS_AUD;
	const email = env.CF_ACCESS_EMAIL?.trim().toLowerCase();
	if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)
		|| !/^[a-f0-9]{64}$/.test(audience) || !email || !/^[^@\s]+@[^@\s]+$/.test(email)) {
		throw new Error('Missing or invalid Cloudflare Access configuration');
	}
	const keys = testKeys ?? createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer));
	return async (assertion) => {
		if (!assertion) return false;
		try {
			const { payload } = await jwtVerify(assertion, keys, {
				algorithms: ['RS256'], issuer, audience, requiredClaims: ['exp', 'email', 'sub'],
			});
			return payload.type === 'app' && typeof payload.email === 'string' && payload.email.toLowerCase() === email;
		} catch {
			return false;
		}
	};
}
