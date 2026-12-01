import { html } from "hono/html";

const providerNames: Record<string, string> = { github: "GitHub", google: "Google" };

/**
 * Asks the signed-in browser to confirm the handoff to the app. The form posts back to the mobile callback,
 * which issues the one-time code, so another app that opens the callback URL cannot get a code without a click.
 * The provider links start a new sign-in for the same code challenge that skips the browser's session.
 */
export const mobileConfirmPage = (email: string, codeChallenge: string, providers: string[]) => html`<!doctype html>
    <html lang="en">
        <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1" />
            <title>Sign in to Stationary</title>
            <style>
                :root {
                    color-scheme: light dark;
                    font-family: system-ui, sans-serif;
                }
                body {
                    max-width: 24rem;
                    margin: 4rem auto;
                    padding: 0 1rem;
                    line-height: 1.5;
                }
                button,
                a {
                    display: block;
                    box-sizing: border-box;
                    width: 100%;
                    padding: 0.75rem;
                    border-radius: 0.5rem;
                    font-size: 1rem;
                    text-align: center;
                }
                button {
                    border: 0;
                    background: #151c27;
                    color: #fff;
                }
                a {
                    margin-top: 0.5rem;
                    border: 1px solid GrayText;
                    color: inherit;
                    text-decoration: none;
                }
                small {
                    color: GrayText;
                }
            </style>
        </head>
        <body>
            <h1>Sign in to the Stationary app</h1>
            <p>Continue as <strong>${email}</strong>?</p>
            <form method="post" action="mobile-callback">
                <input type="hidden" name="code_challenge" value="${codeChallenge}" />
                <button type="submit">Continue</button>
            </form>
            ${providers.length > 0 ? html`<p>Not you? Use another account:</p>` : ""}
            ${providers.map(
                (provider) =>
                    html`<a href="login/social/${provider}?code_challenge=${codeChallenge}&amp;switch_account=1"
                        >Sign in with ${providerNames[provider] ?? provider}</a
                    >`,
            )}
            <p><small>If you did not start this sign-in from the Stationary app, close this page.</small></p>
        </body>
    </html>`;
