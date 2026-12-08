FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc-avr \
    avr-libc \
    binutils-avr \
    gcc-arm-none-eabi \
    libnewlib-arm-none-eabi \
    binutils-arm-none-eabi \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json index.js policy.js ./

# Inside the container the service must listen on all interfaces; publish it on the host loopback only.
ENV PORT=4000 HOST=0.0.0.0
EXPOSE 4000
USER node

CMD ["node", "index.js"]
