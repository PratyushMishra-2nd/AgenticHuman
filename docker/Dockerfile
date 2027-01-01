# A browser on your own server, with a screen you can open and take over.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends xvfb x11vnc novnc websockify fluxbox fonts-noto-core ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npx playwright-core install --with-deps chrome
COPY scripts scripts
COPY src src
COPY practice practice
COPY docker/start.sh /start.sh
RUN chmod +x /start.sh && useradd --create-home agent && mkdir /data && chown agent /data
USER agent
ENV AGENTIC_HUMAN_HOME=/data AGENTIC_HUMAN_APPROVAL_LISTEN=0.0.0.0 AGENTIC_HUMAN_APPROVAL_HOST=127.0.0.1 AGENTIC_HUMAN_APPROVAL_PORT=4181 DISPLAY=:99
VOLUME /data
EXPOSE 4181 6080
ENTRYPOINT ["/start.sh"]
