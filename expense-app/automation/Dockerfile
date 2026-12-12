FROM mcr.microsoft.com/playwright:v1.55.0-noble

WORKDIR /worker

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

CMD ["node", "worker.mjs"]
