# Job-Image: Jeder Factory-Job läuft in einem eigenen Container aus diesem Image.
# Enthält Claude Code, GitHub CLI, git, Node, Python (uv), einen Chromium für Screenshots/E2E-Tests
# und die Werkzeuge für die Plattform-Checks.
FROM mcr.microsoft.com/playwright:v1.65.0-noble

# Das Image wird nur während der Läufe benutzt. Aufräum-Jobs wie "docker image prune -a" löschen es sonst,
# und der Runner bleibt mit config:error stehen. Mit diesem Label lässt es sich ausnehmen:
#   docker image prune -af --filter "until=24h" --filter "label!=software-factory.keep"
# Projekt-Images (.factory/Dockerfile, FROM software-factory-job:latest) erben das Label.
LABEL software-factory.keep="true"
# Only a runner that opts in via FACTORY_REPORT_PROTOCOL=1 publishes reports.
LABEL software-factory.report="1"

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends git jq curl ca-certificates gnupg \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli.gpg \
 && chmod go+r /etc/apt/keyrings/githubcli.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update -qq && apt-get install -y -qq gh \
 && rm -rf /var/lib/apt/lists/*

# Playwright als globales Paket (Browser sind im Basis-Image schon vorhanden)
RUN npm install -g playwright@1.65.0 && npm cache clean --force
ENV NODE_PATH=/usr/lib/node_modules

# Werkzeuge für die Plattform-Checks (conventions/README.md): Workflows, Dockerfiles, Compose- und
# Kubernetes-Dateien statisch prüfen. Docker-CLI mit Compose-Plugin nur für "docker compose config",
# im Job gibt es keinen Daemon und keinen Docker-Socket. Versionen fest, Updates bewusst per PR.
ARG ACTIONLINT_VERSION=1.7.7
ARG HADOLINT_VERSION=2.12.0
ARG HELM_VERSION=3.17.3
ARG KUBECONFORM_VERSION=0.7.0
ARG DOCKER_CLI_VERSION=28.1.1
ARG COMPOSE_VERSION=2.35.1
# Secret-Scan in factory-verify. Gleiche Version wie der Pflicht-Check der Organisation
# (wetransform/gha-workflows, scan-for-secrets.yml, v4.9.0). Hebt die Organisation sie an, hier nachziehen.
ARG GITLEAKS_VERSION=8.30.0
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN case "$(dpkg --print-architecture)" in \
      amd64) GOARCH=amd64; UNAME_M=x86_64; HADOLINT_ARCH=x86_64; GITLEAKS_ARCH=x64 ;; \
      arm64) GOARCH=arm64; UNAME_M=aarch64; HADOLINT_ARCH=arm64; GITLEAKS_ARCH=arm64 ;; \
      *) echo "Architektur nicht unterstützt" >&2; exit 1 ;; \
    esac \
 && GITLEAKS_TGZ="gitleaks_${GITLEAKS_VERSION}_linux_${GITLEAKS_ARCH}.tar.gz" \
 && curl -fsSLO "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/${GITLEAKS_TGZ}" \
 && curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_checksums.txt" \
    | grep " ${GITLEAKS_TGZ}\$" | sha256sum -c - \
 && tar -xzf "${GITLEAKS_TGZ}" -C /usr/local/bin gitleaks && rm "${GITLEAKS_TGZ}" \
 && gitleaks version \
 && curl -fsSL "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_${GOARCH}.tar.gz" \
    | tar -xz -C /usr/local/bin actionlint \
 && curl -fsSL -o /usr/local/bin/hadolint "https://github.com/hadolint/hadolint/releases/download/v${HADOLINT_VERSION}/hadolint-Linux-${HADOLINT_ARCH}" \
 && chmod 0755 /usr/local/bin/hadolint \
 && curl -fsSL "https://get.helm.sh/helm-v${HELM_VERSION}-linux-${GOARCH}.tar.gz" \
    | tar -xz -C /usr/local/bin --strip-components=1 "linux-${GOARCH}/helm" \
 && curl -fsSL "https://github.com/yannh/kubeconform/releases/download/v${KUBECONFORM_VERSION}/kubeconform-linux-${GOARCH}.tar.gz" \
    | tar -xz -C /usr/local/bin kubeconform \
 && curl -fsSL "https://download.docker.com/linux/static/stable/${UNAME_M}/docker-${DOCKER_CLI_VERSION}.tgz" \
    | tar -xz -C /usr/local/bin --strip-components=1 docker/docker \
 && mkdir -p /usr/local/lib/docker/cli-plugins \
 && curl -fsSL -o /usr/local/lib/docker/cli-plugins/docker-compose "https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-${UNAME_M}" \
 && chmod 0755 /usr/local/lib/docker/cli-plugins/docker-compose \
 && actionlint --version && hadolint --version && helm version --short && kubeconform -v \
 && docker --version && docker compose version
SHELL ["/bin/sh", "-c"]

# Factory-Werkzeuge, Playbook, Workflow und Betriebskonventionen
COPY image/bin/ /usr/local/bin/
COPY image/entrypoint.sh /factory/entrypoint.sh
COPY image/preview.sh /factory/preview.sh
COPY image/improve.sh /factory/improve.sh
COPY image/triage.sh /factory/triage.sh
COPY playbooks/factory.md /factory/playbook.md
# Prüfregeln: dieselbe Datei nutzt /to-factory für die Vorprüfung vor der Übergabe. Sie gehören ans Ende des Playbooks.
COPY local-skills/to-factory/check-rules.md /factory/check-rules.md
RUN printf '\n\n' >> /factory/playbook.md && cat /factory/check-rules.md >> /factory/playbook.md
COPY playbooks/improve.md /factory/improve.md
# Triage von Abhängigkeits-Updates (#79): eigenes kurzes Playbook, nicht ein Modus von factory.md
COPY playbooks/triage.md /factory/triage.md
COPY workflows/ /factory/workflows/
COPY conventions/ /factory/conventions/
# Git-Hooks als Leitplanken beim Commit und Push (Spec, Ausnahmen vom Secret-Scan, gitleaks). Ein Skript für alle
# Hook-Namen: Es prüft bei pre-commit und pre-push und ruft danach den gleichnamigen Hook des Repos auf (husky, git-lfs).
# entrypoint.sh schaltet den Ordner für die Git-Aufrufe des Agents ein.
COPY image/hooks/ /factory/hooks/
RUN chmod +x /usr/local/bin/factory-* /usr/local/bin/gh /usr/local/bin/git /usr/local/bin/git-credential-factory /factory/entrypoint.sh /factory/preview.sh /factory/improve.sh /factory/triage.sh /factory/hooks/factory-hook \
 && cd /factory/hooks \
 && for h in applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg \
             post-commit pre-rebase post-checkout post-merge pre-push pre-auto-gc post-rewrite; do ln -s factory-hook "$h"; done

# Claude Code als normaler Nutzer installieren (offizieller Installer)
USER pwuser
ENV HOME=/home/pwuser
RUN curl -fsSL https://claude.ai/install.sh | bash
# Python-Projekte: uv (verwaltet Python-Versionen und Pakete selbst)
RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH=/home/pwuser/.local/bin:$PATH
# Schema-Validierung von .factory/delivery.json (Plattform-Check "delivery-config")
ARG CHECK_JSONSCHEMA_VERSION=0.33.0
RUN uv tool install "check-jsonschema==${CHECK_JSONSCHEMA_VERSION}" && check-jsonschema --version

WORKDIR /work
ENTRYPOINT ["/factory/entrypoint.sh"]
