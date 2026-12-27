#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# A small ext2 root: Debian BusyBox, Debian sudo, a user in group sudo.
# Packages are extracted, never patched.
#
#   tools/mkroot.sh BUSYBOX CACHE SUDO_DEB OUT.img
set -eu

busybox=${1:?busybox binary}
cache=${2:?directory of extracted Debian arm64 .deb files}
sudodeb=${3:?sudo .deb}
out=${4:?output image}

root=$(mktemp -d "${TMPDIR:-/tmp}/ir0-root.XXXXXX")
trap 'unshare --map-root-user --map-auto -- rm -rf "$root"' EXIT INT TERM

extract() {
	deb=$1
	[ -f "$deb" ] || { echo "mkroot: missing $deb" >&2; exit 1; }
	dpkg-deb -x "$deb" "$root"
}

finddeb() {
	found=
	for f in "$cache"/$1; do
		if [ -f "$f" ]; then
			found=$f
			break
		fi
	done
	[ -n "$found" ] || { echo "mkroot: no $cache/$1" >&2; exit 1; }
	printf '%s\n' "$found"
}

mkdir -p "$root/bin" "$root/sbin" "$root/etc" "$root/proc" "$root/sys" \
	"$root/dev" "$root/tmp" "$root/root" "$root/usr/bin" "$root/home" \
	"$root/run" "$root/var/run" "$root/mnt" "$root/mnt/host"

cp "$busybox" "$root/bin/busybox"
chmod 755 "$root/bin/busybox"
ln -s busybox "$root/bin/sh"
ln -s ../bin/busybox "$root/sbin/init"
for app in ls cat echo mount umount mkdir rm cp mv uname ps dmesg sleep \
	sync reboot poweroff halt cttyhack id whoami login getty stty \
	passwd adduser addgroup chmod chown grep hostname ping ifconfig \
	clear; do
	ln -s busybox "$root/bin/$app"
done
ln -s ../../bin/busybox "$root/usr/bin/id"

extract "$sudodeb"
extract "$(finddeb 'libc6_*.deb')"
extract "$(finddeb 'libgcc-s1_*.deb')"
extract "$(finddeb 'libaudit1_*.deb')"
extract "$(finddeb 'libaudit-common_*.deb')"
extract "$(finddeb 'libpam0g_*.deb')"
extract "$(finddeb 'libpam-modules_*.deb')"
extract "$(finddeb 'libpam-modules-bin_*.deb')"
extract "$(finddeb 'libpam-runtime_*.deb')"
extract "$(finddeb 'libselinux1_*.deb')"
extract "$(finddeb 'libssl3t64_*.deb')"
extract "$(finddeb 'zlib1g_*.deb')"
extract "$(finddeb 'libapparmor1_*.deb')"
extract "$(finddeb 'libpcre2-8-0_*.deb')"
extract "$(finddeb 'libzstd1_*.deb')"
extract "$(finddeb 'libcrypt1_*.deb')"
extract "$(finddeb 'libcap2_*.deb')"
extract "$(finddeb 'libacl1_*.deb')"
extract "$(finddeb 'libtinfo6_*.deb')"
extract "$(finddeb 'libncursesw6_*.deb')"
extract "$(finddeb 'ncurses-base_*.deb')"
extract "$(finddeb 'libgpm2_*.deb')"
extract "$(finddeb 'nano_*.deb')"
extract "$(finddeb 'vim-common_*.deb')"
extract "$(finddeb 'vim-runtime_*.deb')"
extract "$(finddeb 'vim-tiny_*.deb')"
extract "$(finddeb 'less_*.deb')"
extract "$(finddeb 'libyyjson0_*.deb')"
extract "$(finddeb 'fastfetch_*.deb')"
extract "$(finddeb 'tree_*.deb')"
extract "$(finddeb 'libreadline8t64_*.deb')"
extract "$(finddeb 'bc_*.deb')"
extract "$(finddeb 'htop_*.deb')"
extract "$(finddeb 'libmagic1t64_*.deb')"
extract "$(finddeb 'libmagic-mgc_*.deb')"
extract "$(finddeb 'file_*.deb')"
extract "$(finddeb 'libcurl4t64_*.deb')"
extract "$(finddeb 'curl_*.deb')"
extract "$(finddeb 'ca-certificates_*.deb')"
extract "$(finddeb 'libbz2-1.0_*.deb')"
extract "$(finddeb 'liblzma5_*.deb')"
extract "$(finddeb 'libbrotli1_*.deb')"
extract "$(finddeb 'libgssapi-krb5-2_*.deb')"
extract "$(finddeb 'libidn2-0_*.deb')"
extract "$(finddeb 'libldap2_*.deb')"
extract "$(finddeb 'libnghttp2-14_*.deb')"
extract "$(finddeb 'libnghttp3-9_*.deb')"
extract "$(finddeb 'libpsl5t64_*.deb')"
extract "$(finddeb 'librtmp1_*.deb')"
extract "$(finddeb 'libssh2-1t64_*.deb')"
extract "$(finddeb 'libk5crypto3_*.deb')"
extract "$(finddeb 'libkrb5-3_*.deb')"
extract "$(finddeb 'libkrb5support0_*.deb')"
extract "$(finddeb 'libsasl2-2_*.deb')"
extract "$(finddeb 'libgnutls30t64_*.deb')"
extract "$(finddeb 'libunistring5_*.deb')"
extract "$(finddeb 'libp11-kit0_*.deb')"
extract "$(finddeb 'libtasn1-6_*.deb')"
extract "$(finddeb 'libhogweed6t64_*.deb')"
extract "$(finddeb 'libnettle8t64_*.deb')"
extract "$(finddeb 'libffi8_*.deb')"
extract "$(finddeb 'libkeyutils1_*.deb')"
extract "$(finddeb 'libcom-err2_*.deb')"
extract "$(finddeb 'libgmp10_*.deb')"
# Debian pam_limits.so, which sudo's PAM stack loads, needs libsystemd.so.0.
extract "$(finddeb 'libsystemd0_*.deb')"
# libcap-ng may live next to the other debs, not in CACHE
capng=$(ls "$(dirname "$sudodeb")"/libcap-ng0_*.deb 2>/dev/null | head -n 1 || true)
[ -n "$capng" ] || capng=$(ls "$cache"/libcap-ng0_*.deb 2>/dev/null | head -n 1 || true)
[ -n "$capng" ] || { echo "mkroot: missing libcap-ng0 .deb" >&2; exit 1; }
extract "$capng"

ln -sfn usr/lib "$root/lib"

# Image configuration: users, PAM stacks generated on Debian by pam-auth-update,
# autologin of the unprivileged user. Not a package patch.
hash=$(openssl passwd -6 ir0)
cat > "$root/etc/passwd" <<EOF
root:x:0:0:root:/root:/bin/sh
ir0:x:1000:1000:ir0:/home/ir0:/bin/sh
EOF
cat > "$root/etc/group" <<EOF
root:x:0:
tty:x:5:ir0
sudo:x:27:ir0
shadow:x:42:
ir0:x:1000:
EOF
cat > "$root/etc/shadow" <<EOF
root:*:20000:0:99999:7:::
ir0:${hash}:20000:0:99999:7:::
EOF
chmod 600 "$root/etc/shadow"
mkdir -p "$root/home/ir0" "$root/etc/pam.d"
printf 'ir0\n' > "$root/etc/hostname"
printf '127.0.0.1\tlocalhost ir0\n' > "$root/etc/hosts"
cat > "$root/etc/nsswitch.conf" <<'EOF'
passwd: files
group: files
shadow: files
hosts: files
EOF
cat > "$root/etc/profile" <<'EOF'
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export HOME=${HOME:-/home/ir0}
export USER=${USER:-ir0}
export PS1='\h:\w\$ '
export TERM=linux
alias ll='ls -la'
alias llh='ls -lah'
EOF
cp "$root/etc/profile" "$root/home/ir0/.profile"

# The certificate bundle is normally made by the package's postinst.
# Extracting the package does not run that script.
if [ -d "$root/usr/share/ca-certificates" ]; then
	mkdir -p "$root/etc/ssl/certs"
	find "$root/usr/share/ca-certificates" -name '*.crt' -print | sort |
		while read -r cert; do cat "$cert"; done > "$root/etc/ssl/certs/ca-certificates.crt"
fi

# Same identity fastfetch shows on ISD. The logo is a file: the Debian
# binary is not patched. Kernel comes from uname -v, plus "generic": the
# kernel does not yet name the build. uname -s stays Linux.
# The CPU line is the model name in /proc/cpuinfo. fastfetch's own CPU
# module looks for "CPU implementer", which this kernel does not print.
cat > "$root/etc/os-release" <<'EOF'
NAME="ISD"
ID=isd
PRETTY_NAME="ISD 0.1 — IR0 Software Distribution"
VERSION_ID="0.1"
EOF
mkdir -p "$root/etc/xdg/fastfetch"
cat > "$root/etc/xdg/fastfetch/logo.txt" <<'EOF'
                                                    $2*
    $1=+==+*+-.         .:*#%%%##*=:.           $2.
   $1.%=*@@@@@@@%#+:..-*@@@%*+=+***%%*-
       $1=%%@@@@@@@@@@@@#-          =%@#.
         $1:=#%@@@@@@@@+             :#@*           $2.
            $1:+*%@@@@@#-             =@@=
               $1.:*@@@@@@%+:         -@@#.
                  $1=@%**#@@@@%*-.    #@@@%-
                  $1:#%*...-+#%@@@@@#%@@@@@@@#+:
                   $1.-+#+:.. ..+%@@@@@@@@@@@@@@@#=.
                      $1:=++++*####*==*##%@@@@@@@@@%=-
  $2.                           .       $1...-=+*%@@%#+-
      $2*                       .
EOF
cat > "$root/etc/xdg/fastfetch/config.jsonc" <<'EOF'
{
  "logo": {
    "type": "file",
    "source": "/etc/xdg/fastfetch/logo.txt",
    "color": { "1": "white", "2": "black" },
    "padding": { "right": 3 }
  },
  "modules": [
    "title",
    "separator",
    {
      "type": "os",
      "key": "OS",
      "format": "{name} {version-id} - IR0 Software Distribution {arch}"
    },
    "host",
    {
      "type": "command",
      "key": "Kernel",
      "text": "set -- $(uname -v); if [ \"$2\" = IR0 ]; then echo \"$2 $3 generic\"; else uname -sr; fi"
    },
    {
      "type": "command",
      "key": "SMP",
      "text": "n=$(grep -c '^processor' /proc/cpuinfo); case \" $(uname -v) \" in *' SMP '*) echo \"online (${n}vCPUs)\";; *) echo \"offline (${n}vCPUs)\";; esac"
    },
    {
      "type": "command",
      "key": "Scheduling strategy",
      "text": "set -- $(uname -v); if [ \"$2\" != IR0 ]; then echo unknown; elif [ \"$4\" = SMP ] || [ \"$4\" = UP ]; then s=$5; else s=$4; fi; case \"$s\" in Priority|priority|prio) echo PRIOR;; *) echo \"$s\";; esac"
    },
    "uptime",
    "shell",
    "display",
    "terminal",
    {
      "type": "command",
      "key": "CPU",
      "text": "grep '^model name' /proc/cpuinfo | /bin/busybox sed -n '1s/.*: //p'"
    },
    "memory",
    "swap",
    "disk",
    "locale",
    "break",
    "colors"
  ]
}
EOF

# IR0's own Doom port, built for this disk. The WAD is the shareware release.
# These two files are local and are not committed.
here=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
[ -n "${DOOM:-}" ] || DOOM=$here/doom-aarch64
[ -n "${DOOM_WAD:-}" ] || DOOM_WAD=$here/doom1.wad
if [ -f "$DOOM" ] && [ -f "$DOOM_WAD" ]; then
	mkdir -p "$root/usr/share/doom" "$root/usr/bin"
	cp "$DOOM" "$root/usr/bin/doom"
	chmod 755 "$root/usr/bin/doom"
	cp "$DOOM_WAD" "$root/usr/share/doom/doom1.wad"
fi

# Image sudoers, not a package patch. The demo user may run only id, and
# ping with a single probe. A root shell, and every other command, is refused.
# !use_pty: this guest has a serial tty, and the password prompt has to stay
# on the console the page types into.
mkdir -p "$root/etc/sudoers.d"
cat > "$root/etc/sudoers" <<'EOF'
Defaults	env_reset
Defaults	secure_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
Defaults	!use_pty
root	ALL=(ALL:ALL) ALL
ir0	ALL=(root) /bin/id, /usr/bin/id, /bin/ping -c 1 *, /usr/bin/ping -c 1 *
EOF
chmod 0440 "$root/etc/sudoers"
rm -f "$root/etc/sudoers.d/ir0"

# Debian PAM stacks that libpam-runtime would install.
cat > "$root/etc/pam.d/common-auth" <<'EOF'
auth	[success=1 default=ignore]	pam_unix.so nullok
auth	requisite			pam_deny.so
auth	required			pam_permit.so
EOF
cat > "$root/etc/pam.d/common-account" <<'EOF'
account	[success=1 new_authtok_reqd=done default=ignore]	pam_unix.so
account	requisite			pam_deny.so
account	required			pam_permit.so
EOF
cat > "$root/etc/pam.d/common-password" <<'EOF'
password	[success=1 default=ignore]	pam_unix.so obscure yescrypt
password	requisite			pam_deny.so
password	required			pam_permit.so
EOF
cat > "$root/etc/pam.d/common-session" <<'EOF'
session	required	pam_unix.so
EOF
cat > "$root/etc/pam.d/common-session-noninteractive" <<'EOF'
session	required	pam_unix.so
EOF

cat > "$root/etc/inittab" <<'EOF'
::sysinit:/bin/mount -t proc proc /proc
::sysinit:/bin/mount -t sysfs sysfs /sys
::sysinit:/bin/mount -t devtmpfs devtmpfs /dev
::sysinit:/bin/mount -t devpts devpts /dev/pts
::sysinit:/bin/hostname -F /etc/hostname
::sysinit:/bin/mount -t 9p ir0share /mnt/host
::sysinit:/bin/chown root:tty /dev/ttyS0 /dev/console /dev/tty /dev/fb0 /dev/events0
::sysinit:/bin/chmod 660 /dev/ttyS0 /dev/console /dev/tty /dev/fb0 /dev/events0
::respawn:/bin/cttyhack /bin/login -f ir0
::ctrlaltdel:/bin/reboot
::shutdown:/bin/umount -a -r
EOF

# sudo, sudoers and the whole tree must be owned by root in the image.
unshare --map-root-user --map-auto -- sh -eu -c '
	root=$1
	out=$2
	chown -R 0:0 "$root"
	chown -R 1000:1000 "$root/home/ir0"
	chmod 4755 "$root/usr/bin/sudo"
	ln -sfn vim.tiny "$root/usr/bin/vim"
	ln -sfn vim.tiny "$root/usr/bin/vi"
	ln -sfn ../usr/bin/nano "$root/bin/nano"
	ln -sfn ../usr/bin/vim.tiny "$root/bin/vim"
	ln -sfn ../usr/bin/less "$root/bin/less"
	ln -sfn ../usr/bin/fastfetch "$root/bin/fastfetch"
	ln -sfn ../usr/bin/tree "$root/bin/tree"
	ln -sfn ../usr/bin/file "$root/bin/file"
	ln -sfn ../usr/bin/htop "$root/bin/htop"
	ln -sfn ../usr/bin/bc "$root/bin/bc"
	ln -sfn ../usr/bin/curl "$root/bin/curl"
	[ -x "$root/usr/bin/doom" ] && ln -sfn ../usr/bin/doom "$root/bin/doom"
	chown root:shadow "$root/usr/sbin/unix_chkpwd"
	chmod 2755 "$root/usr/sbin/unix_chkpwd"
	chmod 0440 "$root/etc/sudoers"
	chmod 600 "$root/etc/shadow"
	rm -f "$out"
	mke2fs -q -F -t ext2 -b 1024 -d "$root" "$out" 163840
' sh "$root" "$out"
echo "$out $(wc -c < "$out") bytes"
