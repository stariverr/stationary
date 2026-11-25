import { html } from "hono/html";

/**
 * Asks the signed-in browser to confirm the handoff to the app. The form posts back to the mobile callback,
 * which issues the one-time code, so another app that opens the callback URL cannot get a code without a click.
 */
export const mobileConfirmPage = (email: string, codeChallenge: string) => html`<!doctype html>
<html lang="en">
    <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Sign in to Stationary</title>
        <style>
            :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
            body { max-width: 24rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5; }
            button { width: 100%; padding: 0.75rem; border: 0; border-radius: 0.5rem; background: #151c27; color: #fff; font-size: 1rem; }
            small { color: GrayText; }
        </style>
    </head>
    <body>
        <h1>Sign in to the Stationary app</h1>
        <p>Continue as <strong>${email}</strong>?</p>
        <form method="post" action="mobile-callback">
            <input type="hidden" name="code_challenge" value="${codeChallenge}" />
            <button type="submit">Continue</button>
        </form>
        <p><small>If you did not start this sign-in from the Stationary app, close this page.</small></p>
    </body>
</html>`;
