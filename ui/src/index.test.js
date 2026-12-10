import React from 'react';
import ReactDOM from 'react-dom';
import {act} from 'react-dom/test-utils';
import axios from 'axios';
import {Extension} from './index';

jest.mock('antd', () => ({ConfigProvider: ({children}) => children}));
jest.mock('argo-rollouts/ui/src/app/components/rollout/rollout', () => ({
    RolloutWidget: ({rollout}) => <div data-testid="actual-weight">{rollout.actualWeight}</div>
}));
jest.mock('axios', () => ({__esModule: true, default: {get: jest.fn()}}));

const app = {metadata: {name: 'test', namespace: 'argocd'}};
const makeTree = () => ({
    nodes: ['canary', 'stable'].map(hash => ({
        kind: 'ReplicaSet',
        name: `example-${hash}`,
        namespace: 'test',
        version: 'v1',
        uid: `${hash}-id`,
        parentRefs: [{kind: 'Rollout', name: 'example'}],
        health: {status: 'Healthy'}
    }))
});
const replicaSetResponse = (available, hash = 'canary') => ({
    data: {manifest: JSON.stringify({
        metadata: {labels: {'rollouts-pod-template-hash': hash}},
        status: {availableReplicas: available}
    })}
});
const makeRollout = () => ({
    metadata: {name: 'example'},
    spec: {strategy: {canary: {steps: [{setWeight: 33}, {pause: {duration: '1h'}}]}}},
    status: {currentStepIndex: 1, currentPodHash: 'canary', stableRS: 'stable', availableReplicas: 5}
});

let container;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    jest.clearAllMocks();
    axios.get.mockImplementation((_url, {params}) =>
        Promise.resolve(params.resourceName === 'example-stable' ? replicaSetResponse(3, 'stable') : replicaSetResponse(2))
    );
});

afterEach(() => {
    act(() => { ReactDOM.unmountComponentAtNode(container); });
    container.remove();
    jest.restoreAllMocks();
});

test('shows the available canary percentage and updates when the tree changes', async () => {
    const resource = makeRollout();
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={makeTree()} resource={resource} />, container);
    });
    expect(container.textContent).toBe('40');

    axios.get.mockResolvedValueOnce(replicaSetResponse(1));
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={makeTree()} resource={resource} />, container);
    });
    expect(container.textContent).toBe('25');
});

test('shows unavailable if the ReplicaSet request fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    axios.get.mockRejectedValueOnce(new Error('request failed'));
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={makeTree()} resource={makeRollout()} />, container);
    });
    expect(container.textContent).toBe('Unavailable');
    expect(error).toHaveBeenCalled();
});

test('ignores a stale ReplicaSet response after a newer tree arrives', async () => {
    let resolveOld;
    axios.get.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
    const resource = makeRollout();
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={makeTree()} resource={resource} />, container);
    });
    axios.get.mockResolvedValueOnce(replicaSetResponse(1));
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={makeTree()} resource={resource} />, container);
    });
    await act(async () => {
        resolveOld(replicaSetResponse(2));
    });
    expect(container.textContent).toBe('25');
});

test('uses the observed routing weight when traffic routing is configured', async () => {
    const resource = makeRollout();
    resource.spec.strategy.canary.trafficRouting = {nginx: {}};
    resource.status.canary = {weights: {canary: {weight: 25}}};
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={makeTree()} resource={resource} />, container);
    });
    expect(container.textContent).toBe('25');
    expect(axios.get).not.toHaveBeenCalled();
});

test.each([
    ['no available replicas', {availableReplicas: 0}, '0'],
    ['no distinct canary revision', {currentPodHash: 'stable'}, '0'],
    ['completed promotion', {currentStepIndex: 2}, '100']
])('handles %s without fetching a ReplicaSet', async (_name, status, expected) => {
    const resource = makeRollout();
    Object.assign(resource.status, status);
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={makeTree()} resource={resource} />, container);
    });
    expect(container.textContent).toBe(expected);
    expect(axios.get).not.toHaveBeenCalled();
});

test('shows zero when the canary ReplicaSet has no available replicas', async () => {
    axios.get.mockResolvedValueOnce(replicaSetResponse(undefined));
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={makeTree()} resource={makeRollout()} />, container);
    });
    expect(container.textContent).toBe('0');
});

test('finds an adopted canary by hash label and does not divide by a stale rollout total', async () => {
    const tree = makeTree();
    tree.nodes[0].name = 'adopted-canary';
    const resource = makeRollout();
    resource.status.availableReplicas = 1;
    await act(async () => {
        ReactDOM.render(<Extension application={app} tree={tree} resource={resource} />, container);
    });
    expect(container.textContent).toBe('40');
});
