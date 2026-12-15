# Put changed code into the images WITHOUT internet. The full Dockerfiles download libraries, so they cannot be built
# offline; these targets start from the images you already loaded and only copy the code in.
#
#   docker build -f docker/offline-update.Dockerfile --target api -t idcp-api:dev .
#   docker build -f docker/offline-update.Dockerfile --target ray -t idcp-ray:dev .
#   docker build -f docker/offline-update.Dockerfile --target web -t idcp-web:dev .     (after: npm run build in frontend/)
#
# A new library (package.json, requirements-*.txt, a pip install in a Dockerfile) still needs a build with internet.
ARG TAG=dev

FROM idcp-api:${TAG} AS api
COPY server/src /app/server/src
COPY runtime /app/runtime
COPY examples /app/examples

FROM idcp-ray:${TAG} AS ray
COPY --chown=ray:users runtime /app/runtime

FROM idcp-web:${TAG} AS web
COPY docker/web.nginx.conf /etc/nginx/templates/default.conf.template
COPY frontend/dist /usr/share/nginx/html
