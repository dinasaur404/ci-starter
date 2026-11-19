// GitHub helpers: checks, comments, pull request heads, file reads, and the
// signed link that runners use to download your code. You do not need to edit this file.

const GITHUB_HEADERS = { "user-agent": "cloudflare-ci-starter" };

// Downloads the commit from SOURCE_URL into ./repo.
export const DOWNLOAD_SOURCE = [
	`node -e 'fetch(process.env.SOURCE_URL).then(async (r) => { if (!r.ok) throw new Error("download failed: " + r.status); require("fs").writeFileSync("source.tgz", Buffer.from(await r.arrayBuffer())); })'`,
	"mkdir repo",
	"tar xzf source.tgz -C repo --strip-components=1",
].join(" && ");

// Get a new checkout in every step. Checkouts cannot be returned from a step.
export async function writeCheck(
	env: Env,
	sha: string,
	name: string,
	update: ScmCheckUpdate,
) {
	const commit = await env.REPO.checkout({ sha });
	try {
		return await commit.checks.write(name, update);
	} finally {
		commit[Symbol.dispose]();
	}
}

export async function commentOnPullRequest(env: Env, mr: number, body: string) {
	const pullRequest = await env.REPO.checkout({ mr });
	try {
		return await pullRequest.comments.write(body);
	} finally {
		pullRequest[Symbol.dispose]();
	}
}

// A pull request checkout does not include its commit SHA, so read it from GitHub.
export async function pullRequestHead(env: Env, mr: number) {
	const outbound = await env.REPO.outbound();
	const response = await outbound.fetch(
		`https://api.github.com/repos/${env.GITHUB_REPO}/commits/refs/pull/${mr}/head`,
		{ headers: GITHUB_HEADERS },
	);
	if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
	const { sha } = await response.json<{ sha: string }>();
	return sha;
}

// The link stays valid long enough for install retries, which can take several minutes.
export async function sourceUrl(env: Env, sha: string, minutes = 60) {
	const expires = Math.floor(Date.now() / 1000) + minutes * 60;
	const signature = await sign(env.SOURCE_SECRET, `${sha}:${expires}`);
	return `${env.SOURCE_ORIGIN}/source/${sha}?expires=${expires}&signature=${signature}`;
}

// Serves one commit's code to a runner, if the URL's signature is valid.
export async function serveSource(request: Request, env: Env) {
	const url = new URL(request.url);
	const [, route, sha] = url.pathname.split("/");
	const expires = Number(url.searchParams.get("expires"));
	const signature = url.searchParams.get("signature") ?? "";

	if (route !== "source" || !/^[0-9a-f]{40}$/.test(sha ?? "")) {
		return new Response("Not found", { status: 404 });
	}

	const expected = await sign(env.SOURCE_SECRET, `${sha}:${expires}`);
	const encoder = new TextEncoder();
	const valid =
		expires > Date.now() / 1000 &&
		signature.length === expected.length &&
		crypto.subtle.timingSafeEqual(
			encoder.encode(signature),
			encoder.encode(expected),
		);
	if (!valid) return new Response("Forbidden", { status: 403 });

	const outbound = await env.REPO.outbound();
	return outbound.fetch(
		`https://api.github.com/repos/${env.GITHUB_REPO}/tarball/${sha}`,
		{ headers: GITHUB_HEADERS },
	);
}

async function sign(secret: string, message: string) {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(message),
	);
	return [...new Uint8Array(signature)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

// Resolves a branch, tag, or pull request ref (such as refs/pull/12/head) to a commit SHA.
export async function resolveRef(env: Env, ref: string) {
	const outbound = await env.REPO.outbound();
	const response = await outbound.fetch(
		`https://api.github.com/repos/${env.GITHUB_REPO}/commits/${encodeURIComponent(ref).replaceAll("%2F", "/")}`,
		{ headers: GITHUB_HEADERS },
	);
	if (response.status === 404 || response.status === 422) {
		throw new Error(`No branch, tag, or commit named "${ref}" in ${env.GITHUB_REPO}`);
	}
	if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
	const { sha } = await response.json<{ sha: string }>();
	return sha;
}

// Reads files at a commit. Missing files are null.
export async function readFiles(env: Env, sha: string, paths: string[]) {
	const commit = await env.REPO.checkout({ sha });
	try {
		const files: Record<string, string | null> = {};
		for (const path of paths) {
			try {
				files[path] = await commit.readFile({ path });
			} catch {
				files[path] = null;
			}
		}
		return files;
	} finally {
		commit[Symbol.dispose]();
	}
}

// Used by `npm run setup` to check that the Cloudflare GitHub app can reach the repository.
export async function repositoryStatus(env: Env) {
	const outbound = await env.REPO.outbound();
	const response = await outbound.fetch(
		`https://api.github.com/repos/${env.GITHUB_REPO}`,
		{ headers: GITHUB_HEADERS },
	);
	const body = response.ok
		? await response.json<{ default_branch?: string }>()
		: {};
	return {
		repo: env.GITHUB_REPO,
		github: response.status,
		defaultBranch: body.default_branch ?? null,
		secret: Boolean(env.SOURCE_SECRET),
	};
}
