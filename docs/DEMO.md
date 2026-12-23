# Демо-команды в гостевом Linux

После загрузки (`WSHLinux.bat`, `dist/wshlinux_single.js` или `./run.sh`):

## Доказать, что это настоящий Linux/MIPS
```sh
uname -a
cat /proc/version
cat /proc/cpuinfo | head -20
cat /proc/meminfo | head -5
cat /proc/partitions
df -h
mount
ls /dev
dmesg | head -20
dmesg | grep -E 'Linux version|DECstation|pvd|EXT4|DZ'
ps
```

## Полезное
```sh
busybox --list | wc -l          # 269 апплетов
ls -l /bin/sh /bin/busybox
cat /proc/filesystems
cat /proc/mounts
free
top                             # q — выход
sha256sum /bin/busybox
cat /proc/interrupts
cat /proc/self/status | head
tar -cf - /etc | wc -c
cat /etc/profile
```

## Математика / интересное
```sh
awk 'BEGIN{s=0; for(i=0;i<100000;i++) s+=((i%2)?-1:1)/(2*i+1); print 4*s}'
awk 'BEGIN{for(i=2;i<=100;i++){p=1; for(j=2;j*j<=i;j++) if(i%j==0){p=0; break}; if(p) printf "%d ", i} print ""}'
seq 1 1000 | awk '{s+=$1} END{print s}'
head -c 32 /dev/urandom | hexdump -C
dd if=/dev/zero of=/dev/null bs=1k count=1000 2>&1
echo $((6*7))
yes | head -5
seq 1 10 | sed 's/^/line /'
date; uptime
```

В образе с Python (`run_py.sh` / QEMU malta):
```sh
python3 -c "print(2**100); import math; print(math.pi)"
```
