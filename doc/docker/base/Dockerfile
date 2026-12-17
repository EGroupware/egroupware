# syntax=docker/dockerfile:1
################################################################################
##
## EGroupware base-php image: official PHP Alpine FPM image + the light,
## universally-cheap extensions (redis/memcached/igbinary/mysqli/pdo_mysql)
## and generic security baseline, shared by every downstream image (CE,
## development, and the hosting-farm's own php-fpm/mserver images).
##
## Does NOT contain smbclient or the heavier CE/EPL-specific extensions
## (gd/xsl/bz2/zip/tidy/bcmath/ldap/pgsql/apcu/gmp) - see ../base/Dockerfile-fpm
## for those.
##
################################################################################
ARG PHP_VERSION=8.5

# pie only publishes amd64/arm64 binaries, no arm/v7 - built as its own
# --platform=$BUILDPLATFORM stage so it still resolves (and runs fine under buildx's qemu
# emulation) when the image itself is being built for arm/v7
FROM --platform=$BUILDPLATFORM ghcr.io/php/pie:1.5.5-bin AS pie

FROM php:${PHP_VERSION}-fpm-alpine
LABEL maintainer="rb@egroupware.org"

ARG PHP_VERSION
ENV PHP_VERSION=$PHP_VERSION

# Match Debian/ondrej's long-standing www-data UID/GID (33): every existing on-premise
# install's bind-mounted /var/lib/egroupware (VFS storage, header.inc.php, backups, ...)
# has files owned by that UID from years of running the previous Debian-based image -
# Alpine's own default (82) would make the entrypoint chown -R all of it on upgrade (days
# on big installs). Done first, before anything else in this image (or anything extending
# it) creates or chowns a single www-data-owned file. The Linux packages (egroupware-docker)
# use 33:33 too, a CI check compares both.
RUN sed -i 's/^www-data:x:82:82:/www-data:x:33:33:/' /etc/passwd \
	&& sed -i 's/^www-data:x:82:/www-data:x:33:/' /etc/group

# PIE (PHP Installer for Extensions, https://github.com/php/pie) replaces pecl: the official php images no
# longer contain pecl/pear from PHP 8.6 on. It is only used while building this image and removed again.
COPY --from=pie /pie /usr/bin/pie

RUN set -e \
	# apk upgrade: security fixes of the Alpine packages since the official php image was built (build.sh checks for upgradable packages, so a rebuild actually removes them)
	&& apk upgrade --no-cache \
	# git, unzip and libtool are needed by PIE (download of the sources, libtoolize)
	&& apk add --no-cache --virtual .build-deps \
		$PHPIZE_DEPS \
		zlib-dev \
		git \
		unzip \
		libtool \
	&& docker-php-ext-install -j$(nproc) mysqli pdo_mysql \
	# PHP 8.6 (so far only a development snapshot): igbinary 3.2.17RC1 and phpredis 6.3.0 do not compile yet
	# (zval_dtor() removed, PG(unserialize_callback_func) is a zend_string now), so the extensions are skipped there
	# until upstream supports it, the image then only has mysqli and pdo_mysql
	# igbinary is pinned to 3.2.17RC1, the only version with PIE support (pecl installed 3.2.16), PIE only installs stable versions by default
	# packagist/GitHub are intermittently flaky (pecl.php.net was too), unrelated to this Dockerfile - retry rather than fail the whole build
	&& case "$PHP_VERSION" in \
		8.[6-9]*|9.*) echo "PHP $PHP_VERSION: igbinary, redis and memcached are not installed (no support yet)" ;; \
		*) apk add --no-cache --virtual .build-deps2 libmemcached-dev cyrus-sasl-dev \
			&& apk add --no-cache libmemcached \
			&& for ext in igbinary/igbinary:3.2.17RC1 phpredis/phpredis php-memcached/php-memcached; do \
				ok=; for i in 1 2 3 4 5; do pie install $ext && ok=1 && break; sleep 5; done; [ -n "$ok" ] || exit 1; \
			done ;; \
	esac \
	&& rm -rf /usr/bin/pie /root/.pie /root/.cache /root/.config \
	&& docker-php-source delete \
	# .build-deps2 only exists if the extensions were built
	&& apk del .build-deps \
	&& (apk del .build-deps2 2>/dev/null || true) \
	# use production php.ini as starting point, like Debian/ondrej's package does
	&& cp /usr/local/etc/php/php.ini-production /usr/local/etc/php/php.ini \
	# activate OpenSSL's "legacy" provider (present on disk, inactive by default since the
	# 1.1->3.x provider split): persisted secrets encrypted years ago under an old OpenSSL
	# build (eg. openid/src/Keys.php's DB-password-encrypted RSA private key) can use PBE
	# schemes (eg. classic PKCS#5 v1.5 pbeWithMD5AndDES-CBC) that only the legacy provider
	# still understands; without this they fail to decrypt at all on this image
	# ("error:0308010C:digital envelope routines::unsupported"), not because the secret
	# changed, but because OpenSSL 3.x no longer loads that provider implicitly
	&& sed -e 's|^default = default_sect|default = default_sect\nlegacy = legacy_sect|' \
		-e 's|^\[default_sect\]|[default_sect]\nactivate = 1\n\n[legacy_sect]\nactivate = 1|' \
		-i /etc/ssl/openssl.cnf \
	# generic security baseline, relevant regardless of what extends this image:
	# precautionary mitigation for CVE-2026-109618/CVE-2026-109619 (two critical PHP RCEs,
	# one reportedly in the session.upload_progress handler) - nothing downstream uses it
	&& sed -e 's|^;\?session.upload_progress.enabled.*|session.upload_progress.enabled = Off|g' \
		# official mitigation for CVE-2026-109619 on PHP 8.5 (blocks the confirmed
		# fatal-backtrace path); harmless no-op on PHP versions without this directive
		-e 's|^;\?fatal_error_backtraces.*|fatal_error_backtraces = 0|g' \
		-e 's|^;\?date.timezone.*|date.timezone = UTC|g' \
		-e 's|^;\?sys_temp_dir.*|sys_temp_dir = /tmp|g' \
		-i /usr/local/etc/php/php.ini \
	# create directory for pid file
	&& mkdir -p /run/php \
	# send logs to stderr to be viewed by docker logs (php-fpm's own Alpine image
	# already defaults error_log to stderr, kept here for parity/documentation)
	&& ln -sf /dev/stderr /var/log/php$PHP_VERSION-fpm.log \
	# the official php image only has php in /usr/local/bin, but hash-bangs, cron jobs and Kubernetes commands use the usual /usr/bin/php
	&& ln -sf /usr/local/bin/php /usr/bin/php

EXPOSE 9000
