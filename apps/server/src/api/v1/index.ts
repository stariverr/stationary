import { Hono } from "hono";
import { AuthEnv, requireApiToken } from "@/lib/auth/middleware";
import library from "./library";
import post from "./post";

/**
 * The public API: a versioned contract for callers outside this repository (docs/external_api.contract.md).
 * Unlike every other route it stays compatible; a breaking change goes into a new version.
 */
const v1 = new Hono<AuthEnv>();
v1.use(requireApiToken);
v1.route("/library", library);
v1.route("/post", post);

export default v1;
