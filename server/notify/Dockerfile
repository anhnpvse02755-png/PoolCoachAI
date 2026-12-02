FROM node:24-bookworm-slim
WORKDIR /app
COPY server/notify/package.json server/notify/package-lock.json ./
RUN npm ci --omit=dev
COPY server/notify/src ./src
COPY build/notify_plan_linux/bundle ./notify-helper
RUN chmod +x ./notify-helper/bin/notify_plan \
    && ./notify-helper/bin/notify_plan --self-test
ENV PORT=8080
ENV NOTIFY_PLAN_BIN=/app/notify-helper/bin/notify_plan
ENV TZ=UTC
EXPOSE 8080
USER node
CMD ["node", "src/main.mjs"]
