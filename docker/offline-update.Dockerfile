# Put changed code into the images WITHOUT internet. The full Dockerfiles download libraries, so they cannot be built
# offline; these targets start from the images you already loaded and only copy the code in.
#
#   docker build -f docker/offline-update.Dockerfile --target api -t idcp-api:dev .
#   docker build -f docker/offline-update.Dockerfile --target ray -t idcp-ray:dev .        (head and workers)
#   docker build -f docker/offline-update.Dockerfile --target ray-gpu -t idcp-ray-gpu:dev .
#   docker build -f docker/offline-update.Dockerfile --target web -t idcp-web:dev .     (after: npm run build in frontend/)
#
# A new library (package.json, requirements-*.txt, a pip install in a Dockerfile) still needs a build with internet.
# For images of a release kit give its version: --build-arg TAG=1.0.0 (and the same after -t, e.g. idcp-api:1.0.0).
ARG TAG=dev

# (the old code is taken out first, so that a file that was deleted from the source does not stay in the image)

FROM idcp-api:${TAG} AS api
RUN rm -rf /app/server/src /app/runtime /app/examples
COPY server/package.json server/package-lock.json /app/server/
COPY server/src /app/server/src
COPY runtime /app/runtime
COPY examples /app/examples

FROM idcp-ray:${TAG} AS ray
RUN sudo rm -rf /app/runtime
COPY --chown=ray:users runtime /app/runtime
COPY docker/ray-start.sh /usr/local/bin/idcp-ray-start
RUN sudo chmod 755 /usr/local/bin/idcp-ray-start

FROM idcp-ray-gpu:${TAG} AS ray-gpu
RUN sudo rm -rf /app/runtime
COPY --chown=ray:users runtime /app/runtime
COPY docker/ray-start.sh /usr/local/bin/idcp-ray-start
RUN sudo chmod 755 /usr/local/bin/idcp-ray-start

FROM idcp-web:${TAG} AS web
RUN rm -rf /usr/share/nginx/html/*
COPY docker/web.nginx.conf /etc/nginx/templates/default.conf.template
COPY frontend/dist /usr/share/nginx/html
