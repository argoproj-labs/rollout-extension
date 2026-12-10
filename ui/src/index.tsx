import { ConfigProvider } from 'antd';
import { RolloutWidget } from 'argo-rollouts/ui/src/app/components/rollout/rollout';
import { ObjectMeta, TypeMeta } from 'argo-rollouts/ui/src/models/kubernetes';
import { RolloutAnalysisRunInfo, RolloutReplicaSetInfo, RolloutRolloutInfo } from 'argo-rollouts/ui/src/models/rollout/generated';
import { default as axios } from 'axios';
import * as React from 'react';
import './dark.css';

export type State = TypeMeta & {metadata: ObjectMeta} & {
    status: any;
    spec: any;
};

const parseInfoFromResourceNode = (app: any, tree: any, resource: State) => {
    const ro: RolloutRolloutInfo = {};
    const {spec, status, metadata} = resource;
    ro.objectMeta = metadata as any;

    ro.analysisRuns = parseAnalysisRuns(app, tree, resource);

    ro.replicaSets = parseReplicaSets(tree, resource);
    const actualWeight = useActualWeight(app, tree, resource);

    if (spec.strategy.canary) {
        ro.strategy = 'Canary';
        const steps = spec.strategy?.canary?.steps || [];
        ro.steps = steps;

        if (steps && status.currentStepIndex !== null && steps.length > 0) {
            ro.step = `${status.currentStepIndex}/${steps.length}`;
        }

        const {currentStepIndex} = parseCurrentCanaryStep(resource);
        ro.setWeight = parseCurrentSetWeight(resource, currentStepIndex);

        ro.actualWeight = actualWeight;
    } else {
        ro.strategy = 'BlueGreen';
    }

    ro.containers = [];
    if (spec.template) {
        for (const c of spec.template?.spec?.containers) {
            ro.containers.push({name: c.name, image: c.image});
        }
    }

    ro.current = status.replicas;
    ro.available = status.availableReplicas;
    return ro;
};

const useActualWeight = (app: any, tree: any, resource: State): string => {
    const [replicaWeight, setReplicaWeight] = React.useState('...');
    const {spec, status, metadata} = resource;
    const canary = spec.strategy?.canary;
    const {currentStep, currentStepIndex} = parseCurrentCanaryStep(resource);
    const canaryHash = status.canary?.weights?.canary?.podTemplateHash || status.currentPodHash;

    React.useEffect(() => {
        if (!canary || !currentStep || canary.trafficRouting || !(status.availableReplicas > 0) || canaryHash === status.stableRS) {
            return;
        }

        const nodes = tree.nodes.filter(node =>
            node.kind === 'ReplicaSet' &&
            node.parentRefs?.some(ref => ref.kind === 'Rollout' && ref.name === metadata.name)
        );
        if (nodes.length === 0) {
            setReplicaWeight('Unavailable');
            return;
        }

        let cancelled = false;
        setReplicaWeight('...');
        Promise.all(nodes.map(node => getResource(app.metadata.name, app.metadata.namespace, node))).then(replicaSets => {
            if (!cancelled) {
                const canaryReplicaSet = replicaSets.find(rs => rs.metadata?.labels?.['rollouts-pod-template-hash'] === canaryHash);
                if (!canaryReplicaSet) {
                    setReplicaWeight('Unavailable');
                    return;
                }
                const total = replicaSets.reduce((sum, rs) => sum + (rs.status?.availableReplicas ?? 0), 0);
                const available = canaryReplicaSet.status?.availableReplicas ?? 0;
                setReplicaWeight(total > 0 ? `${Math.floor(available * 100 / total)}` : '0');
            }
        }).catch(error => {
            if (!cancelled) {
                console.error('Failed to retrieve rollout ReplicaSets', error);
                setReplicaWeight('Unavailable');
            }
        });
        return () => { cancelled = true; };
    }, [app.metadata.name, app.metadata.namespace, tree.nodes, metadata.name, canaryHash, canary, currentStep, status.availableReplicas, status.stableRS]);

    if (!currentStep) {
        return '100';
    }
    if (!(status.availableReplicas > 0)) {
        return '0';
    }
    if (canary?.trafficRouting) {
        return `${status.canary?.weights?.canary?.weight ?? parseCurrentSetWeight(resource, currentStepIndex)}`;
    }
    if (canaryHash === status.stableRS) {
        return '0';
    }
    return replicaWeight;
};

const parseCurrentCanaryStep = (resource: State): {currentStep: any; currentStepIndex: number} => {
    const {status, spec} = resource;
    const canary = spec.strategy?.canary;
    if (!canary || !canary.steps || canary.steps.length === 0) {
        return {currentStep: null, currentStepIndex: -1};
    }
    let currentStepIndex = 0;
    if (status.currentStepIndex) {
        currentStepIndex = status.currentStepIndex;
    }
    if (canary?.steps?.length <= currentStepIndex) {
        return {currentStep: null, currentStepIndex};
    }
    const currentStep = canary?.steps[currentStepIndex];
    return {currentStep, currentStepIndex};
};

const parseCurrentSetWeight = (resource: State, currentStepIndex: number): string => {
    const {status, spec} = resource;
    if (status.abort) {
        return '0';
    }

    for (let i = currentStepIndex; i >= 0; i--) {
        const step = spec.strategy?.canary?.steps[i];
        if (step?.setWeight) {
            return step.setWeight;
        }
    }
    return '0';
};

const parseRevision = (node: any) => {
    for (const item of node.info || []) {
        if (item.name === 'Revision') {
            const parts = item.value.split(':') || [];
            return parts.length === 2 ? parts[1] : '0';
        }
    }
};

const parsePodStatus = (pod: any) => {
    for (const item of pod.info || []) {
        if (item.name === 'Status Reason') {
            return item.value;
        }
    }
};

const parsePodReady = (pod: any) => {
    for (const item of pod.info || []) {
        if (item.name === "Containers") {
            return item.value;
        }
    }
}
const parseAnalysisRuns = (app: any, tree: any, rollout: any): RolloutAnalysisRunInfo[] => {
    const [analysisRunResults, setAnalysisRunResults] = React.useState<RolloutAnalysisRunInfo[]>([]);
    const [analysisRunNodeIds, setAnalysisRunNodeIds] = React.useState<string[]>([]);
    const [isRefresh, setIsRefresh] = React.useState<boolean>(false);

    // Get the list of AnalysisRun node IDs whenever the tree or rollout props change
    React.useMemo(() => {
        const filteredNodes = tree.nodes.filter(node => node.kind === 'AnalysisRun' && node.parentRefs.some(ref => ref.name === rollout.metadata.name));
        const nodeIds = filteredNodes.map(node => node.uid);

        // Check if there are any new AnalysisRun node IDs or if the count has changed from previous node IDs
        if (nodeIds.length !== analysisRunNodeIds.length || !analysisRunNodeIds.every((value, index) => value === nodeIds[index])) {
            setIsRefresh(true);
        }
        setAnalysisRunNodeIds(nodeIds);
    }, [tree.nodes]);

    const rolloutAnalysisRunInfo = async () => {
        const promises: Promise<RolloutAnalysisRunInfo>[] = analysisRunNodeIds.map(async nodeId => {
            const node: any = tree.nodes.find(node => node.uid === nodeId);

            const state = await getResource(app.metadata.name, app.metadata.namespace, node as any);
            return {
                objectMeta: {
                    creationTimestamp: {
                        seconds: node.createdAt
                    },
                    name: node.name,
                    namespace: node.namespace,
                    resourceVersion: node.version,
                    uid: node.uid
                },
                specAndStatus: {
                    spec: state.spec,
                    status: state.status || null
                },
                revision: parseRevision(node),
                status: parseAnalysisRunStatus(node.health.status)
            };
        });

        const newAnalysisRunResults = await Promise.all(promises);
        setIsRefresh(false);
        setAnalysisRunResults(newAnalysisRunResults);
    };
    // Call the API call function only when isRefresh is true and AnalysisRun node IDs exist
    React.useEffect(() => {
        if (isRefresh && analysisRunNodeIds.length > 0) {
            rolloutAnalysisRunInfo();
        }
    }, [isRefresh, analysisRunNodeIds]);

    return analysisRunResults;
};

const parseAnalysisRunStatus = (status: string): string => {
    switch (status) {
        case 'Healthy':
            return 'Successful';
        case 'Progressing':
            return 'Running';
        case 'Degraded':
            return 'Error';
        default:
            return 'Failure';
    }
};

const parseReplicaSets = (tree: any, rollout: any): RolloutReplicaSetInfo[] => {
    const allReplicaSets = [];
    const allPods = [];
    for (const node of tree.nodes) {
        if (node.kind === 'ReplicaSet') {
            allReplicaSets.push(node);
        } else if (node.kind === 'Pod') {
            allPods.push(node);
        }
    }

    const {spec, status} = rollout;
    const strategy = spec?.strategy;
    
    let stablePodHash = null;
    let canaryPodHash = null;
    let activePodHash = null;
    let previewPodHash = null;
    
    if (strategy?.canary) {
        stablePodHash = status?.canary?.weights?.stable?.podTemplateHash || status?.stableRS || null;
        canaryPodHash = status?.canary?.weights?.canary?.podTemplateHash || status?.currentPodHash || null;
    } else if (strategy?.blueGreen) {
        activePodHash = status?.blueGreen?.activeSelector || status?.stableRS || null;
        previewPodHash = status?.blueGreen?.previewSelector || status?.currentPodHash || null;
    }

    const ownedReplicaSets: {[key: string]: any} = {};

    for (const rs of allReplicaSets) {
        for (const parentRef of rs.parentRefs) {
            if (parentRef?.kind === 'Rollout' && parentRef?.name === rollout?.metadata?.name) {
                const pods = [];
                const imagesSet = new Set<string>();
                const initContainerImagesSet = new Set<string>();
                
                const rsPodHash = rs.name.split('-').pop();
                
                let isCanary = false;
                let isStable = false;
                let isActive = false;
                let isPreview = false;
                
                if (strategy?.canary) {
                    if (canaryPodHash && stablePodHash && canaryPodHash === stablePodHash) {
                        isStable = true;
                        isCanary = false;
                    } else if (stablePodHash && rsPodHash === stablePodHash) {
                        isStable = true;
                        isCanary = false;
                    } else if (canaryPodHash && rsPodHash === canaryPodHash) {
                        isCanary = true;
                        isStable = false;
                    } else {
                        isStable = true;
                        isCanary = false;
                    }
                } else if (strategy?.blueGreen) {
                    if (activePodHash && rsPodHash === activePodHash) {
                        isActive = true;
                    } else if (previewPodHash && rsPodHash === previewPodHash) {
                        isPreview = true;
                    } else {
                        isActive = false;
                        isPreview = false;
                    }
                }

                for (const pod of allPods) {
                    const [podParentRef] = pod.parentRefs;
                    if (podParentRef && podParentRef.kind === 'ReplicaSet' && podParentRef.name === rs.name) {
                        const ownedPod = {
                            objectMeta: {
                                name: pod.name,
                                uid: pod.uid,
                                namespace: pod.namespace,
                                creationTimestamp: pod.creationTimestamp
                            },
                            images: pod.images,
                            status: parsePodStatus(pod),
                            revision: parseRevision(rs),
                            ready: parsePodReady(pod),
                            canary: isCanary
                        };
                        
                        if (Array.isArray(pod.images)) {
                            for (const image of pod.images) {
                                imagesSet.add(image);
                            }
                        }
                        
                        if (Array.isArray(pod.initContainerImages)) {
                            for (const initImage of pod.initContainerImages) {
                                initContainerImagesSet.add(initImage);
                            }
                        }
                        
                        pods.push(ownedPod);
                    }
                }
                
                ownedReplicaSets[rs?.name] = {
                    objectMeta: {
                        name: rs.name,
                        uid: rs.uid,
                        namespace: rs.namespace
                    },
                    status: rs?.health.status,
                    revision: parseRevision(rs),
                    images: Array.from(imagesSet),
                    initContainerImages: initContainerImagesSet.size > 0 ? Array.from(initContainerImagesSet) : undefined,
                    canary: isCanary,
                    stable: isStable,
                    active: isActive,
                    preview: isPreview
                };
                
                if (pods.length > 0) {
                    ownedReplicaSets[rs?.name].pods = pods;
                }
            }
        }
    }

    return (Object.values(ownedReplicaSets) || []).map(rs => {
        return rs;
    });
};

const getResource = (name: string | undefined, appNamespace: string | undefined, resource: any): Promise<any> => {
    const params = {
        name,
        appNamespace,
        namespace: resource.namespace,
        resourceName: resource.name,
        version: resource.version,
        kind: resource.kind,
        group: resource.group || ''
    };

    return axios.get(`/api/v1/applications/${name}/resource`, {params}).then(response => {
        const {manifest} = response.data;
        return JSON.parse(manifest);
    });
};

// tslint:disable-next-line:no-empty-interface
interface ApplicationResourceTree {}

export const Extension = (props: {application: any; tree: ApplicationResourceTree; resource: State}) => {
    const ro = parseInfoFromResourceNode(props.application, props.tree, props.resource);
    // antd's click wave renders through ReactDOM.render/createRoot, which React 19's
    // react-dom (the one Argo CD exposes as window.ReactDOM) no longer has
    return (
        <ConfigProvider wave={{disabled: true}}>
            <RolloutWidget rollout={ro} />
        </ConfigProvider>
    );
};

export const component = Extension;

((window: any) => {
    window?.extensionsAPI?.registerResourceExtension(component, 'argoproj.io', 'Rollout', 'Rollout', {icon: 'fa-sharp fa-light fa-bars-progress fa-lg'});
})(window);
