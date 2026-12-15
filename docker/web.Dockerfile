# The web app.
#   target "dev":  the Vite dev server with the libraries installed (docker compose --profile ui): edit frontend/src
#                  on your computer and the page reloads
#   target "web":  the built web app behind nginx, which also passes /api on to the API (production)
FROM node:22-bookworm-slim AS dev
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
EXPOSE 5280
CMD ["npx", "vite", "--host", "0.0.0.0"]

FROM dev AS build
RUN npm run build

FROM nginx:1.27-alpine AS web
COPY docker/web.nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/frontend/dist /usr/share/nginx/html
# where nginx sends /api (the API's address inside Docker or Kubernetes)
ENV IDFP_API_UPSTREAM=http://api:8000
EXPOSE 80
