import { execFileSync } from "node:child_process";

// CI image provisioning only. Use the same Node base as session-work.test.ts.
// The approved image contains only Node and its runtime libraries. In
// particular there is no shell, package manager, git client or entrypoint.
export function checkoutTestImage(): string {
  const input = `FROM node:24-bookworm AS tools
RUN mkdir /runtime && cp -L --parents /usr/local/bin/node $(ldd /usr/local/bin/node | awk '{for(i=1;i<=NF;i++) if (substr($i,1,1)=="/") print $i}') /runtime/
FROM scratch
COPY --from=tools /runtime/ /
`;
  const id = execFileSync("docker", ["build", "--network=none", "--pull=false", "-q", "-"],
    { input, encoding: "utf8", timeout: 150000, stdio: "pipe" }).trim();
  return execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", id],
    { encoding: "utf8", timeout: 10000, stdio: "pipe" }).trim();
}
