// GitHub helpers: checks, comments, pull request heads, file reads, and the
// command that runners use to fetch your code. You do not need to edit this file.

const GITHUB_HEADERS = { "user-agent": "cloudflare-ci-starter" };

// Fetches one commit into ./repo. Run it with the scm binding's outbound() as the runner's
// globalOutbound, which adds the GitHub app's token to the request.
// note: .git differs on every fetch, so keeping it would change every cache key that hashes the code
export function cloneCommand(repo: string, sha: string) {
	return `git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${repo} ${sha} && git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git`;
}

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
	};
}
