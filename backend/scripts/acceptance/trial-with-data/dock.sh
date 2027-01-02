S=/tmp/trial
rm -f /var/run/docker.pid /var/run/docker/containerd/containerd.pid; dockerd > $S/dockerd.log 2>&1 & D=$!
for i in $(seq 60); do docker info >/dev/null 2>&1 && break; sleep 1; done
docker start $(docker ps -aq --filter name=shop117) >/dev/null; echo up
for i in $(seq 680); do [ -e $S/dock.stop ] && break; sleep 10; done; kill $D; wait $D
