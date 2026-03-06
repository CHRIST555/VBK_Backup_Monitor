FROM node:20-alpine AS builder

WORKDIR /app
COPY package.json .
RUN npm install

COPY . .
# VITE_API_URL is intentionally left empty so the browser uses
# relative /api/ paths — nginx proxies these to the backend.
ARG VITE_API_URL=""
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

# ── Production image ──────────────────────────────────────────
FROM nginx:alpine

# Replace default nginx config (HTTP + HTTPS, HTTP→HTTPS redirect)
RUN rm /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf

COPY --from=builder /app/dist /usr/share/nginx/html

# Certs are mounted at runtime via docker-compose — not baked in
RUN mkdir -p /etc/nginx/certs

EXPOSE 80 443
CMD ["nginx", "-g", "daemon off;"]
