#!/bin/bash
# ejento one-shot setup script

set -e

echo "🔧 Setting up ejento..."

# Node deps
npm install

# Build TypeScript
npm run build

# Python deps
pip install pytest pytest-json-report --break-system-packages 2>/dev/null || \
pip install pytest pytest-json-report

# Create needed directories
mkdir -p traces benchmark

echo ""
echo "✅ ejento ready!"
echo ""
echo "Quick start:"
echo "  1. Launch Chrome:   chromium --remote-debugging-port=9222"
echo "  2. Start sandbox:   npx ejento sandbox --verbose"
echo "  3. Run benchmark:   npx ejento benchmark"
echo "  4. Inject chaos:    npx ejento chaos --probability 0.4"
