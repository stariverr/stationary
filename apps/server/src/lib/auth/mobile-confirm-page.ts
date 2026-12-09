import { html } from "hono/html";

const providerNames: Record<string, string> = { github: "GitHub", google: "Google" };

/**
 * Asks the signed-in browser to confirm the handoff to the app. The form posts back to the mobile callback,
 * which issues the one-time code, so another app that opens the callback URL cannot get a code without a click.
 * The provider links start a new sign-in for the same code challenge that skips the browser's session.
 */
export const mobileConfirmPage = (email: string, codeChallenge: string, providers: string[], name?: string | null) => {
    const trimmedName = name?.trim() ?? "";
    const initialSource = trimmedName || email;
    const initial = (initialSource.trim().charAt(0) || "U").toUpperCase();

    return html`<!doctype html>
        <html lang="en">
            <head>
                <meta charset="utf-8" />
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <title>Sign in to Stationary</title>
                <style>
                    :root {
                        color-scheme: light dark;
                        --bg: #fafafa;
                        --card: #ffffff;
                        --muted: #f4f4f5;
                        --text: #09090b;
                        --text-muted: #71717a;
                        --border: #e4e4e7;
                        --primary: #18181b;
                        --primary-fg: #ffffff;
                        --hover: #f4f4f5;
                    }
                    @media (prefers-color-scheme: dark) {
                        :root {
                            --bg: #09090b;
                            --card: #121215;
                            --muted: #1c1c21;
                            --text: #fafafa;
                            --text-muted: #a1a1aa;
                            --border: #27272a;
                            --primary: #fafafa;
                            --primary-fg: #09090b;
                            --hover: #222228;
                        }
                    }
                    * {
                        box-sizing: border-box;
                    }
                    html,
                    body {
                        margin: 0;
                        padding: 0;
                        min-height: 100dvh;
                        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                        background: var(--bg);
                        color: var(--text);
                        -webkit-font-smoothing: antialiased;
                    }
                    body {
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        padding: 1.25rem;
                    }
                    .card {
                        width: 100%;
                        max-width: 24.5rem;
                        background: var(--card);
                        border: 1px solid var(--border);
                        border-radius: 1rem;
                        padding: 1.75rem;
                        box-shadow: 0 8px 30px rgba(0, 0, 0, 0.06);
                    }
                    .logo {
                        width: 3rem;
                        height: 3rem;
                        margin: 0 auto 1rem;
                        border-radius: 0.875rem;
                        background: var(--primary);
                        display: flex;
                        align-items: center;
                        justify-content: center;
                    }
                    .logo-dot {
                        width: 1.125rem;
                        height: 1.125rem;
                        border-radius: 999px;
                        background: var(--primary-fg);
                    }
                    h1 {
                        margin: 0;
                        font-size: 1.25rem;
                        font-weight: 700;
                        letter-spacing: -0.02em;
                        text-align: center;
                    }
                    .subtitle {
                        margin: 0.375rem 0 1.25rem;
                        font-size: 0.875rem;
                        color: var(--text-muted);
                        text-align: center;
                    }
                    .account-box {
                        display: flex;
                        align-items: center;
                        gap: 0.75rem;
                        padding: 0.75rem 0.875rem;
                        border-radius: 0.75rem;
                        background: var(--muted);
                        border: 1px solid var(--border);
                        margin-bottom: 1rem;
                    }
                    .avatar {
                        width: 2.25rem;
                        height: 2.25rem;
                        border-radius: 999px;
                        background: var(--primary);
                        color: var(--primary-fg);
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        font-size: 0.875rem;
                        font-weight: 600;
                        flex-shrink: 0;
                    }
                    .account-meta {
                        min-width: 0;
                        flex: 1;
                    }
                    .account-name {
                        font-size: 0.875rem;
                        font-weight: 600;
                        color: var(--text);
                        white-space: nowrap;
                        overflow: hidden;
                        text-overflow: ellipsis;
                    }
                    .account-email {
                        font-size: 0.8125rem;
                        color: var(--text-muted);
                        white-space: nowrap;
                        overflow: hidden;
                        text-overflow: ellipsis;
                    }
                    .btn {
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        width: 100%;
                        height: 2.75rem;
                        padding: 0 1rem;
                        border-radius: 0.625rem;
                        font-size: 0.9375rem;
                        font-weight: 600;
                        text-decoration: none;
                        cursor: pointer;
                        transition:
                            opacity 0.15s ease,
                            background-color 0.15s ease,
                            transform 0.1s ease;
                    }
                    .btn:active {
                        transform: scale(0.99);
                    }
                    .btn-primary {
                        border: 0;
                        background: var(--primary);
                        color: var(--primary-fg);
                    }
                    .btn-primary:hover {
                        opacity: 0.9;
                    }
                    .divider {
                        display: flex;
                        align-items: center;
                        gap: 0.625rem;
                        margin: 1.25rem 0 0.75rem;
                        font-size: 0.75rem;
                        color: var(--text-muted);
                    }
                    .divider::before,
                    .divider::after {
                        content: "";
                        flex: 1;
                        height: 1px;
                        background: var(--border);
                    }
                    .providers {
                        display: flex;
                        flex-direction: column;
                        gap: 0.5rem;
                    }
                    .btn-secondary {
                        border: 1px solid var(--border);
                        background: transparent;
                        color: var(--text);
                        font-size: 0.875rem;
                        font-weight: 500;
                        height: 2.5rem;
                    }
                    .btn-secondary:hover {
                        background: var(--hover);
                    }
                    .footnote {
                        margin: 1.25rem 0 0;
                        font-size: 0.75rem;
                        line-height: 1.5;
                        color: var(--text-muted);
                        text-align: center;
                    }
                </style>
            </head>
            <body>
                <main class="card">
                    <div class="logo" aria-hidden="true"><div class="logo-dot"></div></div>
                    <h1>Sign in to the Stationary app</h1>
                    <p class="subtitle">Continue with your signed-in account</p>
                    <div class="account-box">
                        <div class="avatar">${initial}</div>
                        <div class="account-meta">
                            ${trimmedName ? html`<div class="account-name">${trimmedName}</div>` : ""}
                            <div class="account-email"><!--email_off-->${email}<!--/email_off--></div>
                        </div>
                    </div>
                    <form method="post" action="mobile-callback">
                        <input type="hidden" name="code_challenge" value="${codeChallenge}" />
                        <button type="submit" class="btn btn-primary">Continue</button>
                    </form>
                    ${providers.length > 0
                        ? html`
                              <div class="divider">Use another account</div>
                              <div class="providers">
                                  ${providers.map(
                                      (provider) =>
                                          html`<a
                                              class="btn btn-secondary"
                                              href="login/social/${provider}?code_challenge=${codeChallenge}&amp;switch_account=1"
                                              >Sign in with ${providerNames[provider] ?? provider}</a
                                          >`,
                                  )}
                              </div>
                          `
                        : ""}
                    <p class="footnote">If you did not start this sign-in from the Stationary app, you can safely close this page.</p>
                </main>
            </body>
        </html>`;
};
