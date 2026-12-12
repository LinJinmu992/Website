import { createHash, createHmac } from 'node:crypto';

export function createR2Client(env, slugify, normalizeMediaCollection) {
	const hmac = (key, value, encoding) => createHmac('sha256', key).update(value).digest(encoding);
	const sha256 = (value) => createHash('sha256').update(value).digest('hex');
	const encodePath = (key) => key.split('/').map(encodeURIComponent).join('/');

	const getR2Config = () => {
		const {
			R2_ACCOUNT_ID,
			R2_ACCESS_KEY_ID,
			R2_SECRET_ACCESS_KEY,
			R2_BUCKET,
			R2_PUBLIC_BASE_URL,
		} = env;

		if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET || !R2_PUBLIC_BASE_URL) {
			throw new Error('R2 environment variables are not configured');
		}

		return { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_BASE_URL };
	};

	const createR2Key = ({ filename, hash, collection, suffix = '' }) => {
		const now = new Date();
		const folder = now.toISOString().slice(0, 7).replace('-', '/');
		const prefix = normalizeMediaCollection(collection);
		const basename = slugify(String(filename).replace(/\.[^.]+$/, ''));
		return `${prefix}/${folder}/${basename}-${hash.slice(0, 12)}${suffix}.webp`;
	};

	const requestR2 = async ({ method, key, contentType = 'application/octet-stream', buffer = Buffer.alloc(0) }) => {
		const {
			R2_ACCOUNT_ID,
			R2_ACCESS_KEY_ID,
			R2_SECRET_ACCESS_KEY,
			R2_BUCKET,
		} = getR2Config();

		const now = new Date();
		const date = now.toISOString().slice(0, 10).replaceAll('-', '');
		const amzDate = `${date}T${now.toISOString().slice(11, 19).replaceAll(':', '')}Z`;
		const host = `${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
		const path = `/${R2_BUCKET}/${encodePath(key)}`;
		const payloadHash = sha256(buffer);
		const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';
		const canonicalHeaders = [
			`content-type:${contentType}`,
			`host:${host}`,
			`x-amz-content-sha256:${payloadHash}`,
			`x-amz-date:${amzDate}`,
			'',
		].join('\n');
		const canonicalRequest = [method, path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
		const credentialScope = `${date}/auto/s3/aws4_request`;
		const stringToSign = [
			'AWS4-HMAC-SHA256',
			amzDate,
			credentialScope,
			sha256(canonicalRequest),
		].join('\n');
		const dateKey = hmac(`AWS4${R2_SECRET_ACCESS_KEY}`, date);
		const regionKey = hmac(dateKey, 'auto');
		const serviceKey = hmac(regionKey, 's3');
		const signingKey = hmac(serviceKey, 'aws4_request');
		const signature = hmac(signingKey, stringToSign, 'hex');
		const authorization = `AWS4-HMAC-SHA256 Credential=${R2_ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

		const response = await fetch(`https://${host}${path}`, {
			method,
			headers: {
				authorization,
				'content-type': contentType,
				'x-amz-content-sha256': payloadHash,
				'x-amz-date': amzDate,
			},
			body: method === 'DELETE' ? undefined : buffer,
		});

		if (!response.ok) {
			throw new Error(`R2 ${method} failed: ${response.status} ${await response.text()}`);
		}
		return response;
	};

	const uploadToR2 = async ({ key, contentType, buffer }) => {
		const { R2_PUBLIC_BASE_URL } = getR2Config();
		await requestR2({ method: 'PUT', key, contentType, buffer });

		return {
			key,
			url: `${R2_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}`,
		};
	};

	const deleteFromR2 = async (key) => {
		if (!key) return;
		await requestR2({ method: 'DELETE', key }).catch((error) => {
			console.error(JSON.stringify({
				message: 'R2 cleanup failed',
				key,
				error: error instanceof Error ? error.message : String(error),
			}));
		});
	};

	return { sha256, createR2Key, uploadToR2, deleteFromR2 };
}
