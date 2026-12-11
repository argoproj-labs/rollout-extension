module.exports = {
    roots: ['<rootDir>/src'],
    // index.tsx calls window.extensionsAPI when it loads
    testEnvironment: 'jsdom',
    transform: {
        // transpile only, like the webpack build (transpileOnly in webpack.config.js)
        '^.+\\.tsx?$': ['ts-jest', {tsconfig: '<rootDir>/src/tsconfig.json', isolatedModules: true}],
    },
    moduleNameMapper: {
        '\\.(css|scss)$': '<rootDir>/__mocks__/styleMock.js',
    },
};
