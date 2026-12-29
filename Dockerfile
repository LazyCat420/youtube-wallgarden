# ── Build stage: zip the extension for the download link ──
FROM alpine:latest AS builder
RUN apk add --no-cache zip
WORKDIR /app
COPY extension extension
RUN zip -r wallgarden.zip extension

# ── Build stage: minify app.js / app.css and secondary scripts ──
FROM node:20-alpine AS minifier
WORKDIR /build
COPY app/ app/
RUN npx --yes terser@5.27.0 app/app.js -o app/app.min.js --compress --mangle \
    && for f in ontology.js ontologyRenderer.js taxonomy.js eraWindow.js discoverPersonalize.js discoverFeed.js qualityScoring.js channelTrust.js musicSeeds.js; do \
         npx --yes terser@5.27.0 "app/$f" -o "app/$f" --compress --mangle || exit 1; \
       done \
    && npx --yes clean-css-cli@5.6.3 app/app.css -o app/app.min.css

# ── Final image: nginx (static + proxies) AND the Python sync API, together,
#    run side-by-side by supervisord. One container, one port (8007). ──
FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends nginx supervisor \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /etc/nginx/sites-enabled/default

# Sync API (talks to the shared MongoDB via MONGO_URI at runtime)
WORKDIR /app/sync
COPY sync-service/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY sync-service/main.py sync-service/brain_graph.py sync-service/feed_candidates.py sync-service/signal_merge.py sync-service/channel_trust.py sync-service/channel_trust_parse.py ./

# nginx site config (its /sync/ location proxies to 127.0.0.1:8017)
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Static dashboard + extension + zip
COPY extension /usr/share/nginx/html/extension
COPY --from=builder /app/wallgarden.zip /usr/share/nginx/html/wallgarden.zip
COPY app/ /usr/share/nginx/html/
COPY --from=minifier /build/app/app.min.js /usr/share/nginx/html/app.min.js
COPY --from=minifier /build/app/app.min.css /usr/share/nginx/html/app.min.css
COPY --from=minifier /build/app/ontology.js /usr/share/nginx/html/ontology.js
COPY --from=minifier /build/app/ontologyRenderer.js /usr/share/nginx/html/ontologyRenderer.js
COPY --from=minifier /build/app/taxonomy.js /usr/share/nginx/html/taxonomy.js
COPY --from=minifier /build/app/eraWindow.js /usr/share/nginx/html/eraWindow.js
COPY --from=minifier /build/app/discoverPersonalize.js /usr/share/nginx/html/discoverPersonalize.js
COPY --from=minifier /build/app/discoverFeed.js /usr/share/nginx/html/discoverFeed.js
COPY --from=minifier /build/app/qualityScoring.js /usr/share/nginx/html/qualityScoring.js
COPY --from=minifier /build/app/channelTrust.js /usr/share/nginx/html/channelTrust.js
COPY --from=minifier /build/app/musicSeeds.js /usr/share/nginx/html/musicSeeds.js

# Run both processes
COPY supervisord.conf /etc/supervisor/conf.d/wallgarden.conf

EXPOSE 8007
CMD ["supervisord", "-c", "/etc/supervisor/supervisord.conf"]
