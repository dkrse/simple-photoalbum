FROM rust:1-bookworm AS build
WORKDIR /app
COPY Cargo.toml ./
COPY src src
COPY migrations migrations
RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libheif-examples libheif1 libde265-0 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/target/release/photoalbum /usr/local/bin/photoalbum
COPY static static
EXPOSE 5104
CMD ["photoalbum"]
