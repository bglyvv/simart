# One image definition for every service; pick it with --build-arg SERVICE.
#   docker build --build-arg SERVICE=identity -t simart-identity .
# Services: gateway, identity, site, family, content, partners, exam, chat,
# lesson, mail, or all (the whole backend in one process, see cmd/all).
# On Render, set SERVICE as an environment variable: Render passes env vars to
# the Docker build as build args (see render.yaml).

FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG SERVICE
RUN test -n "$SERVICE" || (echo "--build-arg SERVICE is required" && exit 1)
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/app ./cmd/${SERVICE}

# Static binary on a minimal, non-root base (no shell, no package manager).
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/app /app
USER nonroot:nonroot
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["/app"]
