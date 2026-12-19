import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RolloutWidget} from 'argo-rollouts/ui/src/app/components/rollout/rollout';
import {Extension} from './index';

jest.mock('axios', () => {
    const get = jest.fn();
    // index.tsx uses the default export
    return {get, default: {get}};
});
jest.mock('antd', () => ({ConfigProvider: ({children}: any) => children}));
jest.mock('argo-rollouts/ui/src/app/components/rollout/rollout', () => ({RolloutWidget: jest.fn(() => null)}));

const rollout = {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Rollout',
    metadata: {name: 'demo', namespace: 'default'},
    spec: {strategy: {canary: {steps: []}}, template: {spec: {containers: []}}},
    status: {replicas: 1, availableReplicas: 1, stableRS: 'abc123', currentPodHash: 'abc123'}
};

const replicaSet = {
    kind: 'ReplicaSet',
    name: 'demo-abc123',
    uid: 'owned-rs',
    namespace: 'default',
    parentRefs: [{kind: 'Rollout', name: 'demo'}],
    health: {status: 'Healthy'},
    info: [{name: 'Revision', value: 'Revision:1'}]
};

const pod = {
    kind: 'Pod',
    name: 'demo-abc123-pod',
    uid: 'owned-pod',
    namespace: 'default',
    parentRefs: [{kind: 'ReplicaSet', name: 'demo-abc123'}],
    images: ['example/image:latest'],
    info: [{name: 'Containers', value: '1/1'}]
};

describe('resource tree nodes without parents', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (RolloutWidget as jest.Mock).mockReturnValue(null);
    });

    const unownedNodes = ['AnalysisRun', 'ReplicaSet', 'Pod'].flatMap(kind =>
        [undefined, null, []].map(parentRefs => [kind, parentRefs])
    );

    it.each(unownedNodes)('renders an unowned %s with parentRefs=%p while retaining owned resources', (kind, parentRefs) => {
        const nodes = [
            {kind, name: 'unowned', uid: 'unowned', namespace: 'default', parentRefs},
            replicaSet,
            pod
        ];

        expect(() => renderToStaticMarkup(<Extension application={{}} tree={{nodes}} resource={rollout} />)).not.toThrow();

        const parsedRollout = (RolloutWidget as jest.Mock).mock.calls[0][0].rollout;
        expect(parsedRollout.replicaSets).toHaveLength(1);
        expect(parsedRollout.replicaSets[0].objectMeta.name).toBe('demo-abc123');
        expect(parsedRollout.replicaSets[0].pods).toHaveLength(1);
        expect(parsedRollout.replicaSets[0].pods[0].objectMeta.name).toBe('demo-abc123-pod');
        expect(parsedRollout.replicaSets[0].images).toEqual(['example/image:latest']);
    });
});

describe('analysis run status', () => {
    const axios = require('axios');
    const {render, unmountComponentAtNode} = require('react-dom');
    const {act} = require('react-dom/test-utils');

    // Argo CD health for an AnalysisRun (resource_customizations/argoproj.io/AnalysisRun/health.lua)
    const cases = [
        ['Successful', 'Healthy'],
        ['Failed', 'Degraded'],
        ['Error', 'Degraded'],
        ['Inconclusive', 'Unknown'],
        ['Running', 'Progressing'],
        ['Pending', 'Progressing']
    ];

    beforeEach(() => {
        jest.clearAllMocks();
        (RolloutWidget as jest.Mock).mockReturnValue(null);
    });

    it.each(cases)('shows phase %s for an AnalysisRun with health %s', async (phase, health) => {
        const analysisRun = {
            kind: 'AnalysisRun',
            group: 'argoproj.io',
            version: 'v1alpha1',
            name: 'demo-abc123-1',
            uid: 'ar-1',
            namespace: 'default',
            parentRefs: [{kind: 'Rollout', name: 'demo'}],
            health: {status: health},
            info: [{name: 'Revision', value: 'Revision:1'}]
        };
        axios.get.mockResolvedValue({
            data: {manifest: JSON.stringify({kind: 'AnalysisRun', spec: {metrics: []}, status: {phase}})}
        });

        const container = document.createElement('div');
        await act(async () => {
            render(<Extension application={{metadata: {name: 'app', namespace: 'argocd'}}} tree={{nodes: [analysisRun, replicaSet, pod]}} resource={rollout} />, container);
        });
        // let the AnalysisRun fetch resolve and re-render
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 0));
        });
        unmountComponentAtNode(container);

        const calls = (RolloutWidget as jest.Mock).mock.calls;
        const analysisRuns = calls[calls.length - 1][0].rollout.analysisRuns;
        expect(analysisRuns).toHaveLength(1);
        expect(analysisRuns[0].status).toBe(phase);
    });

    it('shows Pending for an AnalysisRun that has no phase yet', async () => {
        axios.get.mockResolvedValue({data: {manifest: JSON.stringify({kind: 'AnalysisRun', spec: {metrics: []}})}});
        const analysisRun = {
            kind: 'AnalysisRun',
            name: 'demo-abc123-1',
            uid: 'ar-1',
            namespace: 'default',
            parentRefs: [{kind: 'Rollout', name: 'demo'}],
            health: {status: 'Progressing'}
        };

        const container = document.createElement('div');
        await act(async () => {
            render(<Extension application={{metadata: {name: 'app', namespace: 'argocd'}}} tree={{nodes: [analysisRun]}} resource={rollout} />, container);
        });
        // let the AnalysisRun fetch resolve and re-render
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 0));
        });
        unmountComponentAtNode(container);

        const calls = (RolloutWidget as jest.Mock).mock.calls;
        expect(calls[calls.length - 1][0].rollout.analysisRuns[0].status).toBe('Pending');
    });
});
