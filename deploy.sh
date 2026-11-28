#!/bin/bash
# ==========================================
# @file: deploy.sh
# @description: Interactive installer, GitHub updater, and uninstaller for Monyx Server Monitor
# @dependencies: bash, systemd, curl, git, node/npm
# @state: Stable
# @last_updated: 2026-11-28 v1.0.0
# ==========================================

set -u

# ==========================================
# SEGMENT: CONFIG & COLORS
# ==========================================

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

INSTALL_DIR="/opt/monyx"
BACKUP_DIR="/opt/monyx_backup"
DEFAULT_REPO="https://github.com/jnckcode/Monyx.git"
DEFAULT_BRANCH="main"

# ==========================================
# SEGMENT: HELPER FUNCTIONS
# ==========================================

require_root() {
  if [ "$EUID" -ne 0 ]; then
    echo -e "${RED}Error: Please run this script as root (sudo ./deploy.sh).${NC}"
    exit 1
  fi
}

ensure_node() {
  echo -e "\n${YELLOW}[1/6] Checking system dependencies...${NC}"
  if ! command -v node &> /dev/null; then
    echo -e "${YELLOW}Node.js not found. Installing Node.js LTS (v20)...${NC}"
    if ! command -v curl &> /dev/null; then
      apt-get update && apt-get install -y curl
    fi
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
    apt-get install -y nodejs build-essential sqlite3
  else
    echo -e "${GREEN}Node.js is already installed ($(node -v)).${NC}"
  fi

  if ! command -v make &> /dev/null || ! command -v g++ &> /dev/null; then
    echo -e "${YELLOW}Installing build-essential for SQLite module compilation...${NC}"
    apt-get install -y build-essential
  fi
}

setup_systemd_and_sudoers() {
  echo -e "\n${YELLOW}[5/6] Registering systemd service...${NC}"
  local NODE_PATH
  NODE_PATH=$(which node)

  cat > /etc/systemd/system/monyx.service <<EOF
[Unit]
Description=Monyx Armbian Server Monitor
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=$INSTALL_DIR
ExecStart=$NODE_PATH server.js
Restart=always
RestartSec=10
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable monyx
  systemctl restart monyx

  echo -e "\n${YELLOW}[6/6] Setting up sudoers & journald limits...${NC}"
  cat > /etc/sudoers.d/monyx <<EOF
# Sudoers permissions for Monyx whitelisted services and power actions
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * nginx
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * docker
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * mariadb
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * mysql
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * ssh
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * sshd
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * zerotier-one
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * smbd
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * nmbd
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * apache2
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * postgresql
ALL ALL=(ALL) NOPASSWD: /usr/bin/systemctl * monyx
ALL ALL=(ALL) NOPASSWD: /sbin/reboot, /sbin/poweroff, /sbin/shutdown
ALL ALL=(ALL) NOPASSWD: /usr/sbin/reboot, /usr/sbin/poweroff, /usr/sbin/shutdown

ALL ALL=(ALL) NOPASSWD: /bin/systemctl * nginx
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * docker
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * mariadb
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * mysql
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * ssh
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * sshd
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * zerotier-one
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * smbd
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * nmbd
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * apache2
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * postgresql
ALL ALL=(ALL) NOPASSWD: /bin/systemctl * monyx
ALL ALL=(ALL) NOPASSWD: /usr/bin/reboot, /usr/bin/poweroff, /usr/bin/shutdown
EOF
  chmod 0440 /etc/sudoers.d/monyx

  if [ -f "/etc/systemd/journald.conf" ]; then
    if grep -q "SystemMaxUse=" /etc/systemd/journald.conf; then
      sed -i 's/.*SystemMaxUse=.*/SystemMaxUse=50M/' /etc/systemd/journald.conf
    else
      echo "SystemMaxUse=50M" >> /etc/systemd/journald.conf
    fi
    systemctl restart systemd-journald
  fi
}

verify_service() {
  sleep 2
  if systemctl is-active --quiet monyx; then
    local PORT_NUM
    PORT_NUM=$(grep -E '^PORT=' "$INSTALL_DIR/.env" 2>/dev/null | cut -d= -f2)
    PORT_NUM=${PORT_NUM:-3000}
    local IP_ADDR
    IP_ADDR=$(hostname -I | awk '{print $1}')
    echo -e "\n${GREEN}==========================================${NC}"
    echo -e "${GREEN}Monyx is running!${NC}"
    echo -e "Access URL: ${CYAN}http://${IP_ADDR}:${PORT_NUM}${NC}"
    echo -e "${GREEN}==========================================${NC}"
  else
    echo -e "\n${RED}Warning: Monyx service failed to start.${NC}"
    echo -e "Check logs: ${YELLOW}journalctl -u monyx -n 50 --no-pager${NC}"
  fi
}

# ==========================================
# SEGMENT: INSTALL
# ==========================================

do_install() {
  echo -e "${BLUE}==========================================${NC}"
  echo -e "${BLUE}     Installing Monyx Server Monitor      ${NC}"
  echo -e "${BLUE}==========================================${NC}"

  local SOURCE_DIR
  SOURCE_DIR="$(pwd)"

  ensure_node

  echo -e "\n${YELLOW}[2/6] Copying files to ${INSTALL_DIR}...${NC}"
  if [ -d "$INSTALL_DIR" ]; then
    echo -e "${YELLOW}Existing installation found. Backing up to ${BACKUP_DIR}...${NC}"
    rm -rf "$BACKUP_DIR"
    mv "$INSTALL_DIR" "$BACKUP_DIR"
  fi

  mkdir -p "$INSTALL_DIR"
  cp -r config middleware public routes services package.json package-lock.json server.js deploy.sh "$INSTALL_DIR/" 2>/dev/null || {
    rsync -aq --exclude='node_modules' --exclude='.git' --exclude='database.sqlite*' --exclude='backups' "$SOURCE_DIR/" "$INSTALL_DIR/"
  }
  chmod +x "$INSTALL_DIR/deploy.sh" 2>/dev/null || true

  # Restore SQLite DB if present in backup
  if ls "$BACKUP_DIR"/database.sqlite* 1> /dev/null 2>&1; then
    echo -e "${GREEN}Restoring existing SQLite database...${NC}"
    cp "$BACKUP_DIR"/database.sqlite* "$INSTALL_DIR/"
  fi

  cd "$INSTALL_DIR" || exit 1

  echo -e "\n${YELLOW}[3/6] Setting up environment configuration...${NC}"
  if [ ! -f "$INSTALL_DIR/.env" ]; then
    if [ -f "$BACKUP_DIR/.env" ]; then
      echo -e "${GREEN}Restoring previous .env configuration.${NC}"
      cp "$BACKUP_DIR/.env" "$INSTALL_DIR/.env"
    elif [ -f "$SOURCE_DIR/.env" ]; then
      echo -e "${GREEN}Copying .env from installation source.${NC}"
      cp "$SOURCE_DIR/.env" "$INSTALL_DIR/.env"
    else
      local JWT_SECRET ADMIN_USER ADMIN_PASS PORT
      JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")

      read -p "Enter admin username [default: admin]: " ADMIN_USER
      ADMIN_USER=${ADMIN_USER:-admin}

      read -p "Enter admin password [default: root]: " ADMIN_PASS
      ADMIN_PASS=${ADMIN_PASS:-root}

      read -p "Enter server port [default: 3000]: " PORT
      PORT=${PORT:-3000}

      cat > "$INSTALL_DIR/.env" <<EOF
PORT=$PORT
JWT_SECRET=$JWT_SECRET
ADMIN_USERNAME=$ADMIN_USER
ADMIN_PASSWORD=$ADMIN_PASS
EOF
      echo -e "${GREEN}Generated .env configuration.${NC}"
    fi
  else
    echo -e "${GREEN}.env already exists. Skipping generation.${NC}"
  fi

  echo -e "\n${YELLOW}[4/6] Installing Node.js packages (production)...${NC}"
  npm install --omit=dev --no-audit --no-fund

  setup_systemd_and_sudoers
  verify_service
}

# ==========================================
# SEGMENT: UPDATE FROM GITHUB
# ==========================================

do_update() {
  echo -e "${CYAN}==========================================${NC}"
  echo -e "${CYAN}     Updating Monyx from GitHub           ${NC}"
  echo -e "${CYAN}==========================================${NC}"

  if [ ! -d "$INSTALL_DIR" ]; then
    echo -e "${YELLOW}Monyx is not installed at ${INSTALL_DIR}.${NC}"
    read -p "Run fresh installation instead? [Y/n]: " RUN_INST
    RUN_INST=${RUN_INST:-y}
    if [[ "$RUN_INST" =~ ^[Yy]$ ]]; then
      do_install
    fi
    return
  fi

  if ! command -v git &> /dev/null; then
    echo -e "${YELLOW}git not found. Installing git...${NC}"
    apt-get update && apt-get install -y git
  fi

  read -p "GitHub repository URL [${DEFAULT_REPO}]: " REPO_URL
  REPO_URL=${REPO_URL:-$DEFAULT_REPO}

  read -p "Branch [${DEFAULT_BRANCH}]: " BRANCH
  BRANCH=${BRANCH:-$DEFAULT_BRANCH}

  local TMP_DIR
  TMP_DIR=$(mktemp -d /tmp/monyx-update-XXXXXX)

  echo -e "\n${YELLOW}[1/5] Fetching latest code from ${REPO_URL} (${BRANCH})...${NC}"
  if ! git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$TMP_DIR"; then
    echo -e "${RED}Failed to clone repository. Update aborted.${NC}"
    rm -rf "$TMP_DIR"
    return 1
  fi

  echo -e "\n${YELLOW}[2/5] Backing up .env and SQLite database...${NC}"
  local STAMP
  STAMP=$(date +%Y%m%d_%H%M%S)
  mkdir -p "$BACKUP_DIR/$STAMP"
  [ -f "$INSTALL_DIR/.env" ] && cp "$INSTALL_DIR/.env" "$BACKUP_DIR/$STAMP/"
  cp "$INSTALL_DIR"/database.sqlite* "$BACKUP_DIR/$STAMP/" 2>/dev/null || true
  echo -e "${GREEN}Backup saved to ${BACKUP_DIR}/${STAMP}${NC}"

  echo -e "\n${YELLOW}[3/5] Stopping monyx service & updating files...${NC}"
  systemctl stop monyx 2>/dev/null || true

  for item in config middleware public routes services package.json package-lock.json server.js deploy.sh; do
    if [ -e "$TMP_DIR/$item" ]; then
      rm -rf "$INSTALL_DIR/$item"
      cp -r "$TMP_DIR/$item" "$INSTALL_DIR/"
    fi
  done
  chmod +x "$INSTALL_DIR/deploy.sh" 2>/dev/null || true
  rm -rf "$TMP_DIR"

  echo -e "\n${YELLOW}[4/5] Updating Node.js dependencies...${NC}"
  cd "$INSTALL_DIR" || exit 1
  npm install --omit=dev --no-audit --no-fund

  echo -e "\n${YELLOW}[5/5] Restarting monyx service...${NC}"
  systemctl daemon-reload
  systemctl restart monyx
  verify_service
}

# ==========================================
# SEGMENT: UNINSTALL
# ==========================================

do_uninstall() {
  echo -e "${RED}==========================================${NC}"
  echo -e "${RED}    Uninstalling Monyx Server Monitor     ${NC}"
  echo -e "${RED}==========================================${NC}"

  echo -e "\n${YELLOW}[1/4] Stopping and disabling monyx service...${NC}"
  if systemctl is-active --quiet monyx; then
    systemctl stop monyx
    echo -e "${GREEN}Service stopped.${NC}"
  fi

  if systemctl is-enabled --quiet monyx &>/dev/null; then
    systemctl disable monyx
    echo -e "${GREEN}Service disabled.${NC}"
  fi

  if [ -f "/etc/systemd/system/monyx.service" ]; then
    rm -f /etc/systemd/system/monyx.service
    systemctl daemon-reload
    echo -e "${GREEN}Systemd service removed.${NC}"
  fi

  echo -e "\n${YELLOW}[2/4] Removing sudoers configuration...${NC}"
  if [ -f "/etc/sudoers.d/monyx" ]; then
    rm -f /etc/sudoers.d/monyx
    echo -e "${GREEN}Sudoers configuration removed.${NC}"
  fi

  echo -e "\n${YELLOW}[3/4] Cleaning application directory...${NC}"
  if [ -d "$INSTALL_DIR" ]; then
    read -p "Delete all Monyx data (SQLite DB & .env)? [y/N]: " CONFIRM
    CONFIRM=${CONFIRM:-n}

    if [[ "$CONFIRM" =~ ^[Yy]$ ]]; then
      rm -rf "$INSTALL_DIR"
      echo -e "${GREEN}Application folder $INSTALL_DIR removed completely.${NC}"
    else
      echo -e "${YELLOW}Keeping database and .env. Removing source files...${NC}"
      find "$INSTALL_DIR" -mindepth 1 -not -name 'database.sqlite*' -not -name '.env' -not -name 'backups' -delete 2>/dev/null
      echo -e "${GREEN}Cleaned codebase. Data kept at $INSTALL_DIR.${NC}"
    fi
  else
    echo -e "${GREEN}No application folder found at $INSTALL_DIR.${NC}"
  fi

  echo -e "\n${GREEN}[4/4] Uninstall completed!${NC}"
}

# ==========================================
# SEGMENT: STATUS CHECK
# ==========================================

do_status() {
  echo -e "${BLUE}==========================================${NC}"
  echo -e "${BLUE}     Monyx Service Status                 ${NC}"
  echo -e "${BLUE}==========================================${NC}"
  if [ -d "$INSTALL_DIR" ]; then
    echo -e "Install Dir : ${GREEN}${INSTALL_DIR}${NC}"
  else
    echo -e "Install Dir : ${RED}Not installed${NC}"
  fi

  if systemctl is-active --quiet monyx; then
    echo -e "Service     : ${GREEN}active (running)${NC}"
  else
    echo -e "Service     : ${RED}inactive / not found${NC}"
  fi

  echo -e "\n${YELLOW}Recent Logs:${NC}"
  journalctl -u monyx -n 10 --no-pager 2>/dev/null || echo "No systemd logs available."
}

# ==========================================
# SEGMENT: INTERACTIVE MENU & CLI ENTRYPOINT
# ==========================================

show_menu() {
  local STATE_LABEL
  if systemctl is-active --quiet monyx 2>/dev/null; then
    STATE_LABEL="${GREEN}Running${NC}"
  elif [ -d "$INSTALL_DIR" ]; then
    STATE_LABEL="${YELLOW}Installed (Stopped)${NC}"
  else
    STATE_LABEL="${RED}Not Installed${NC}"
  fi

  echo -e "\n${BOLD}${BLUE}==========================================${NC}"
  echo -e "${BOLD}${BLUE}   MONYX DEPLOYMENT MANAGER               ${NC}"
  echo -e "${BOLD}${BLUE}==========================================${NC}"
  echo -e "Status: ${STATE_LABEL}  |  Path: ${INSTALL_DIR}\n"
  echo -e "  ${BOLD}1)${NC} Install Monyx (Fresh / Reinstall)"
  echo -e "  ${BOLD}2)${NC} Update Monyx from GitHub (Preserve DB & .env)"
  echo -e "  ${BOLD}3)${NC} Uninstall Monyx"
  echo -e "  ${BOLD}4)${NC} Check Service Status & Logs"
  echo -e "  ${BOLD}0)${NC} Exit\n"

  read -p "Select an option [0-4]: " CHOICE
  case "$CHOICE" in
    1) do_install ;;
    2) do_update ;;
    3) do_uninstall ;;
    4) do_status ;;
    0) echo "Bye."; exit 0 ;;
    *) echo -e "${RED}Invalid option.${NC}"; exit 1 ;;
  esac
}

require_root

case "${1:-}" in
  install)   do_install ;;
  update)    do_update ;;
  uninstall) do_uninstall ;;
  status)    do_status ;;
  "")        show_menu ;;
  *)
    echo "Usage: sudo $0 [install|update|uninstall|status]"
    exit 1
    ;;
esac

