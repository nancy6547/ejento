# ejento sandbox container
# Provides an isolated Chromium + CDP endpoint for safe agent testing

FROM node:20-slim

# Install Chromium and system deps
RUN apt-get update && apt-get install -y \
    chromium \
    python3 \
    python3-pip \
    python3-venv \
    curl \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package files
COPY package.json ./
COPY packages/firewall/package.json packages/firewall/
COPY packages/chaos/package.json packages/chaos/
COPY cli/package.json cli/

# Install Node deps
RUN npm install --workspaces

# Copy source
COPY . .

# Build TypeScript
RUN npm run build

# Install Python deps for shrink module
RUN pip3 install pytest pytest-json-report --break-system-packages

# Expose CDP port
EXPOSE 9222

# Start script: launches Chromium + ejento sandbox
CMD ["sh", "-c", \
  "chromium --headless=new --disable-gpu --remote-debugging-port=9222 \
   --remote-debugging-address=0.0.0.0 \
   --no-sandbox --disable-dev-shm-usage \
   about:blank & sleep 2 && \
   node cli/dist/index.js sandbox --port 9222 --verbose"]
