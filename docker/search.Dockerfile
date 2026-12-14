# The search node: Elasticsearch with the ICU plugin (word splitting for every language, case and accent folding).
# The plugin is installed here, at build time, so the image works without internet afterwards: build it (or pull it
# from your registry) and save it before an offline install (install-guide.md).
ARG ES_VERSION=8.15.3
FROM docker.elastic.co/elasticsearch/elasticsearch:${ES_VERSION}
RUN bin/elasticsearch-plugin install --batch analysis-icu
