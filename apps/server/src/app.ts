import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { aiRouter } from "@/api/ai";
import authRouter from "@/api/auth";
import healthApp from "@/api/health";
import importRouter from "@/api/import";
import { jobsApp } from "@/api/jobs";
import library from "@/api/library";
import media from "@/api/media";
import post from "@/api/post";
import search from "@/api/search";
import tag from "@/api/tag";
import task from "@/api/task";
import trash from "@/api/trash";
import user from "@/api/user";
import { env } from "@/global/env";
import { Code } from "@/lib/code";
import { error } from "@/lib/response";

/** Answers a thrown error with the standard error body; anything but an HTTPException is a 500 that is logged. */
export function handleError(err: Error, c: import("hono").Context) {
    if (err instanceof HTTPException) {
        const code = err.status === 401 ? Code.UNAUTHORIZED : err.status < 500 ? Code.INVALID_PARAMETER : Code.INTERNAL_SERVER_ERROR;
        return c.json(error(code, err.message), err.status);
    }
    console.error(`[Server] ${c.req.method} ${c.req.path} failed:`, err);
    return c.json(error(Code.INTERNAL_SERVER_ERROR, "Internal server error"), 500);
}

export const app = new Hono();

// One line per request. The path leaves out the query string, which may carry tokens.
app.use(async (c, next) => {
    const start = performance.now();
    await next();
    console.log(`[Request] ${c.req.method} ${c.req.path} ${c.res.status} ${Math.round(performance.now() - start)}ms`);
});
app.use(
    "*",
    cors({
        origin: env.TRUSTED_ORIGINS,
        allowMethods: ["GET", "HEAD", "PUT", "POST", "DELETE", "PATCH", "OPTIONS"],
        exposeHeaders: ["Content-Length"],
        maxAge: 600,
        credentials: true,
    }),
);
app.onError(handleError);

app.route("/api/health", healthApp);
app.route("/api/auth", authRouter);
app.route("/api/post", post);
app.route("/api/media", media);
app.route("/api/import", importRouter);
app.route("/api/task", task);
app.route("/api/user", user);
app.route("/api/library", library);
app.route("/api/ai", aiRouter);
app.route("/api/search", search);
app.route("/api/tag", tag);
app.route("/api/trash", trash);
app.route("/api/jobs", jobsApp);
