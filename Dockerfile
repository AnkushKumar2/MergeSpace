FROM node:20-alpine AS frontend-builder

WORKDIR /app
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_PLAUSIBLE_DOMAIN
ARG VITE_GA_ID
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
ENV VITE_PLAUSIBLE_DOMAIN=$VITE_PLAUSIBLE_DOMAIN
ENV VITE_GA_ID=$VITE_GA_ID
COPY ./Frontend/vite-project/package*.json ./
RUN npm ci
COPY ./Frontend/vite-project .
RUN npm run build


FROM node:20-alpine

WORKDIR /app
COPY ./backend .
RUN npm ci --omit=dev

COPY --from=frontend-builder /app/dist ./public
COPY ./migrations ./migrations

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node","server.js"]
