# Easypanel builds from deploy-notify, which contains the helper bundle in bin/ and lib/.
# The helper bundle needs the adjacent lib directory even when it is empty.
FROM node:24-bookworm-slim
WORKDIR /app
ENV TZ=UTC NODE_ENV=production PORT=8080 NOTIFY_PLAN_BIN=/app/bin/notify_plan
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY bin ./bin
COPY lib ./lib
RUN chmod +x ./bin/notify_plan && [ "$(uname -m)" = "x86_64" ] && ./bin/notify_plan --self-test >/dev/null
USER node
EXPOSE 8080
CMD ["node", "src/main.mjs"]
