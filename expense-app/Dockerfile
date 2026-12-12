# Debian base: the dev/test stage runs Playwright's Chromium browser tests,
# which need glibc (the browser builds do not run on Alpine).
FROM node:24-slim AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS dev
COPY . .
RUN npx playwright install --with-deps chromium
ENTRYPOINT ["sh", "./docker/entrypoint.sh"]
CMD ["npm", "run", "dev"]

FROM dev AS build
RUN npx prisma generate && npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/prisma ./prisma
COPY docker/entrypoint.sh ./docker/entrypoint.sh
RUN mkdir -p /app/.tesseract \
  && wget -q https://tessdata.projectnaptha.com/4.0.0/eng.traineddata.gz -O- \
  | gunzip > /app/.tesseract/eng.traineddata
COPY --from=build /app/node_modules/tesseract.js ./node_modules/tesseract.js
COPY --from=build /app/node_modules/tesseract.js-core ./node_modules/tesseract.js-core
RUN npm i -g prisma@6.19.3 --no-save
ENTRYPOINT ["sh", "./docker/entrypoint.sh"]
CMD ["node", "server.js"]
