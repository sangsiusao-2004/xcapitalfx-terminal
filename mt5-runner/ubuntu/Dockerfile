# Máy chạy MT5 cho Ubuntu, đóng thành một khu riêng. Dựng từ thư mục goi/ do dong-goi.ps1 tạo ra.
ARG BASE=ubuntu:22.04
FROM ${BASE} AS helper
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends gcc-mingw-w64-x86-64 >/dev/null
COPY helper.c /src/
RUN x86_64-w64-mingw32-gcc -municode -DUNICODE -D_UNICODE -O2 -s -Wall -Werror -o /src/helper.exe /src/helper.c -lpsapi

FROM ${BASE}
# Phiên bản Wine và Node đã thử cùng bản MT5 trong gói. Đổi một trong ba thì phải thử lại toàn bộ.
ARG WINE=12.0~rc3~jammy-1
ARG NODE_SHA=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2
ENV DEBIAN_FRONTEND=noninteractive
COPY winehq.key node.tar.xz /tmp/
# MT5 chỉ có bản 64-bit: bỏ phần Wine 32-bit để ảnh nhỏ đi một nửa. Gói wine-staging chỉ chứa vài lệnh gọi, nên giải nén thẳng.
RUN set -e; apt-get update -qq; \
  apt-get install -y -qq --no-install-recommends ca-certificates gnupg xz-utils >/dev/null; \
  gpg --show-keys --with-colons /tmp/winehq.key | grep -q '^fpr:::::::::D43F640145369C51D786DDEA76F1A20FF987672F:'; \
  mkdir -p /etc/apt/keyrings; gpg --dearmor -o /etc/apt/keyrings/winehq.gpg /tmp/winehq.key; \
  echo 'deb [arch=amd64 signed-by=/etc/apt/keyrings/winehq.gpg] https://dl.winehq.org/wine-builds/ubuntu jammy main' > /etc/apt/sources.list.d/winehq.list; \
  apt-get update -qq; \
  apt-get install -y -qq --no-install-recommends wine-staging-amd64=${WINE} libfreetype6 libfontconfig1 libgnutls30 fonts-dejavu-core xvfb xauth tzdata >/dev/null; \
  cd /tmp; apt-get download -qq wine-staging=${WINE}; dpkg -x wine-staging_*.deb /; for b in wine wineserver wineboot; do ln -sf /opt/wine-staging/bin/$b /usr/local/bin/$b; done; wine --version; \
  echo "${NODE_SHA}  /tmp/node.tar.xz" | sha256sum -c -; mkdir -p /opt/node; tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 --wildcards '*/bin/node' '*/LICENSE'; ln -s /opt/node/bin/node /usr/local/bin/node; \
  apt-get purge -y -qq gnupg xz-utils >/dev/null; apt-get autoremove -y -qq >/dev/null; rm -rf /var/lib/apt/lists/* /var/cache/apt/* /tmp/* /usr/share/doc /usr/share/man; \
  useradd -m -u 10001 mt5; mkdir -p /data; chown mt5:mt5 /data
COPY mt5/ /opt/mt5/
COPY --from=helper /src/helper.exe /opt/mt5/
COPY runner/ /opt/runner/
COPY kiem-tra.js thu-mo.js /opt/runner/
RUN chmod -R a+rX,go-w /opt/mt5 /opt/runner
USER mt5
ENV WINEARCH=win64 HOME=/home/mt5 TZ=UTC WINEPREFIX=/home/mt5/wine MT5_RUNNER_DATA=/data MT5_RUNNER_HOST=0.0.0.0 MT5_RUNNER_PORT=39500 MT5_RUNNER_MAX=4
WORKDIR /home/mt5
RUN WINEDEBUG=-all WINEDLLOVERRIDES='mscoree,mshtml=' xvfb-run -a sh -c 'wineboot -i >/dev/null 2>&1; wineserver -w'; test -f $WINEPREFIX/system.reg; rm -rf /tmp/.X* /tmp/.wine*
VOLUME /data
EXPOSE 39500
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD ["node", "/opt/runner/kiem-tra.js"]
CMD ["node", "/opt/runner/runner.js"]
