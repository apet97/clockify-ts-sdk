import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

/** Hashes every file under dir (sorted relative path, NUL, bytes, NUL) so two output trees compare by digest. */
export async function treeDigest(dir) {
    const files = [];
    async function walk(current) {
        for (const entry of await readdir(current)) {
            const absolute = path.join(current, entry);
            const info = await stat(absolute);
            if (info.isDirectory()) await walk(absolute);
            else if (info.isFile()) files.push(path.relative(dir, absolute).replace(/\\/g, "/"));
        }
    }
    await walk(dir);
    const hash = createHash("sha256");
    for (const file of files.sort()) hash.update(file).update("\0").update(await readFile(path.join(dir, file))).update("\0");
    return { hash: hash.digest("hex"), count: files.length };
}
