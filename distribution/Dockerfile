# Local validation only. Build from the extracted linux-x64 CLI archive.
# The legacy Setup supervisor must never select a runtime or own this volume.
FROM ghcr.io/dizys/t3code-docker@sha256:0ee2eb061615de30f49d185e912bf5d1563d4ae117360c837a60ee0a6483891a
ARG REVISION
LABEL org.opencontainers.image.source="https://github.com/shaonianlaochen/t3code" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.title="io.github.shaonianlaochen.workbench"
USER root
WORKDIR /opt/slwb
COPY lio LICENSE TRADEMARK.md ./
COPY client ./client
COPY node_modules ./node_modules
COPY resource-monitor ./resource-monitor
COPY lib ./lib
RUN test -n "$REVISION" && chmod 0755 lio && mkdir -p /var/lib/slwb && chown t3 /var/lib/slwb
ENV HOME=/var/lib/slwb SLWB_HOME=/var/lib/slwb/.slwb
USER t3
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fsS http://127.0.0.1:43773/.well-known/t3/environment >/dev/null || exit 1
ENTRYPOINT ["/opt/slwb/lio"]
CMD ["serve","--host","0.0.0.0","--port","43773"]
