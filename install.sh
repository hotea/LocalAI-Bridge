#!/bin/bash
set -e

REPO_URL="https://github.com/SuKiN-a/LocalAI-Bridge.git"
DIR_NAME="LocalAI-Bridge"
MIN_NODE_VERSION=20

echo "=== LocalAI-Bridge Installer ==="
echo ""

# Check if Node.js is installed
if ! command -v node &> /dev/null; then
  echo "Error: Node.js is not installed."
  echo "Please install Node.js >= $MIN_NODE_VERSION from https://nodejs.org/"
  exit 1
fi

# Check Node.js version
NODE_VERSION=$(node -v | sed 's/^v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt "$MIN_NODE_VERSION" ]; then
  echo "Error: Node.js >= $MIN_NODE_VERSION is required (found v$(node -v | sed 's/^v//'))"
  echo "Please upgrade from https://nodejs.org/"
  exit 1
fi

echo "Node.js v$(node -v | sed 's/^v//') detected"

# Check if npm is available
if ! command -v npm &> /dev/null; then
  echo "Error: npm is not installed."
  exit 1
fi

# Clone if needed
if [ -d "$DIR_NAME" ]; then
  echo "Directory '$DIR_NAME' already exists, pulling latest..."
  cd "$DIR_NAME"
  git pull
else
  echo "Cloning $REPO_URL..."
  git clone "$REPO_URL"
  cd "$DIR_NAME"
fi

# Install dependencies
echo ""
echo "Installing dependencies..."
npm install

echo ""
echo "=== Installation complete ==="
echo ""
echo "To start the server:"
echo "  cd $DIR_NAME"
echo "  npm run dev"
echo ""
echo "The API will be available at http://127.0.0.1:6271"
